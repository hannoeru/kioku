import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export interface Observation {
  category: string
  text: string
  tags: string[]
}

export interface Link {
  rel: string
  to_title: string
  context: string | null
}

export interface Derived {
  observations: Observation[]
  links: Link[]
}

const processor = unified().use(remarkParse).use(remarkGfm)

type Root = ReturnType<typeof processor.parse>
type MdNode = Root | Root['children'][number]

/** Source text of one block, plus a copy with inline code blanked out so its brackets and hashes match nothing. */
interface Line {
  raw: string
  masked: string
}

const INLINE_LINK_REL = 'links_to'
const CONTEXT_BEFORE = 100
const CONTEXT_AFTER = 140
const CATEGORY = /^\[([^[\]()]+)\]\s+(?=\S)/
const TIMESTAMP_CATEGORY = /^\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?(?:\s+-\s+\d{1,3}:\d{2}(?::\d{2})?(?:[.,]\d{1,3})?)?$/
const RELATION_TYPE = /^[^\s[\]]+$/

export function extractDerived(body: string): Derived {
  const observations: Observation[] = []
  const links: Link[] = []
  const seenLinks = new Set<string>()

  const addLink = (link: Link) => {
    const key = `${link.rel}\0${link.to_title}`
    if (seenLinks.has(key))
      return
    seenLinks.add(key)
    links.push(link)
  }

  const readInline = (line: Line) => {
    for (const { start, end } of wikilinkSpans(line.masked)) {
      const target = linkTarget(line.raw.slice(start + 2, end))
      if (target) {
        addLink({
          rel: INLINE_LINK_REL,
          to_title: target,
          context: contextAround(line.raw, start),
        })
      }
    }
  }

  const readListLine = (line: Line, isTask: boolean, inQuote: boolean) => {
    if (!inQuote && !isTask) {
      const observation = parseObservation(line)
      if (observation)
        observations.push(observation)
    }
    const relation = parseRelation(line)
    if (relation)
      addLink(relation)
    else
      readInline(line)
  }

  const visit = (node: MdNode, inQuote: boolean) => {
    if (node.type === 'listItem') {
      const [first, ...rest] = node.children
      if (first?.type === 'paragraph') {
        readListLine(lineOf(body, first), typeof node.checked === 'boolean', inQuote)
        rest.forEach(child => visit(child, inQuote))
        return
      }
    }
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
      readInline(lineOf(body, node))
      return
    }
    if ('children' in node)
      node.children.forEach(child => visit(child, inQuote || node.type === 'blockquote'))
  }

  visit(processor.parse(body), false)
  return { observations, links }
}

function lineOf(body: string, node: MdNode): Line {
  const start = node.position?.start.offset ?? 0
  const end = node.position?.end.offset ?? 0
  const raw = body.slice(start, end)
  const masked = raw.split('')
  const blank = (child: MdNode) => {
    if (child.type === 'inlineCode') {
      for (let i = (child.position?.start.offset ?? 0) - start; i < (child.position?.end.offset ?? 0) - start; i++) {
        if (masked[i] !== '\n')
          masked[i] = ' '
      }
    }
    else if ('children' in child) {
      child.children.forEach(blank)
    }
  }
  blank(node)
  return {
    raw,
    masked: masked.join(''),
  }
}

function parseObservation({ raw, masked }: Line): Observation | null {
  const match = CATEGORY.exec(masked)
  if (!match?.[1])
    return null
  const category = match[1].trim()
  if (TIMESTAMP_CATEGORY.test(category) || isTaskMarker(category))
    return null
  const content = match[0].length
  const tags = masked.slice(content).split(/\s+/).filter(word => word.startsWith('#')).flatMap(word => word.split('#').filter(Boolean))
  return {
    category,
    text: flatten(raw.slice(content)),
    tags: [
      ...new Set(tags),
    ],
  }
}

function isTaskMarker(category: string): boolean {
  return category.length === 1 && (category === 'x' || category === 'X' || !/[\p{L}\p{N}]/u.test(category))
}

function parseRelation({ raw, masked }: Line): Link | null {
  const [span] = wikilinkSpans(masked)
  if (!span)
    return null
  const rel = relationType(masked.slice(0, span.start).trim())
  if (!rel)
    return null
  const target = linkTarget(raw.slice(span.start + 2, span.end))
  if (!target)
    return null
  const after = masked.slice(span.end + 2).trim()
  if (after && !isSingleParenthesized(after))
    return null
  const context = after
    ? flatten(raw.slice(span.end + 2).trim().slice(1, -1))
    : ''
  return { rel, to_title: target, context: context || null }
}

function relationType(before: string): string | null {
  const quote = before[0]
  if ((quote === '"' || quote === '\'') && before.length > 1 && before.endsWith(quote))
    return before.slice(1, -1).trim() || null
  return RELATION_TYPE.test(before)
    ? before
    : null
}

function isSingleParenthesized(text: string): boolean {
  if (!text.startsWith('('))
    return false
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') {
      depth++
    }
    else if (text[i] === ')') {
      depth--
      if (depth === 0)
        return i === text.length - 1
    }
  }
  return false
}

/** Outermost `[[...]]` spans; `start` is the index of `[[`, `end` the index of the closing `]]`. */
function wikilinkSpans(text: string): { start: number, end: number }[] {
  const spans: { start: number, end: number }[] = []
  let start = text.indexOf('[[')
  while (start !== -1) {
    if (isEscaped(text, start)) {
      start = text.indexOf('[[', start + 2)
      continue
    }
    let depth = 1
    let pos = start + 2
    let end = -1
    while (pos < text.length) {
      if (text.startsWith('[[', pos) && !isEscaped(text, pos)) {
        depth++
        pos += 2
      }
      else if (text.startsWith(']]', pos) && !isEscaped(text, pos)) {
        depth--
        if (depth === 0) {
          end = pos
          break
        }
        pos += 2
      }
      else {
        pos++
      }
    }
    if (end === -1)
      break
    spans.push({ start, end })
    start = text.indexOf('[[', end + 2)
  }
  return spans
}

function isEscaped(text: string, position: number): boolean {
  let slashes = 0
  for (let i = position - 1; i >= 0 && text[i] === '\\'; i--)
    slashes++
  return slashes % 2 === 1
}

/** `[[Target|Alias]]` links to `Target`. */
function linkTarget(inner: string): string {
  return flatten(inner.split('|')[0] ?? '')
}

function contextAround(raw: string, start: number): string {
  const offset = flatten(raw.slice(0, start)).length
  const text = flatten(raw)
  const from = Math.max(0, offset - CONTEXT_BEFORE)
  return text.slice(from, offset + CONTEXT_AFTER).trim()
}

/** Joins continuation lines of a block, dropping their indentation and blockquote markers. */
function flatten(text: string): string {
  return text.replace(/\n[\t >]*/g, ' ').replace(/\s+/g, ' ').trim()
}
