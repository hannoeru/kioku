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

// The vault's applyDerived schema enforces these limits; extraction stops at them so that every body gives valid input.
export const DERIVED_LIMITS = {
  items: 10_000,
  label: 1000,
  text: 64 * 1024,
} as const

const processor = unified().use(remarkParse).use(remarkGfm)

type Root = ReturnType<typeof processor.parse>
type MdNode = Root | Root['children'][number]

interface Line {
  raw: string
  codeBlanked: string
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
    if (seenLinks.has(key) || links.length >= DERIVED_LIMITS.items || link.rel.length > DERIVED_LIMITS.label || link.to_title.length > DERIVED_LIMITS.label)
      return
    seenLinks.add(key)
    links.push(link)
  }

  const readInline = (line: Line) => {
    let joined: JoinedText | undefined
    for (const { start, closeAt } of wikilinkSpans(line.codeBlanked)) {
      const target = linkTarget(line.raw.slice(start + 2, closeAt))
      if (target) {
        joined ??= joinWithOffsets(line.raw)
        addLink({
          rel: INLINE_LINK_REL,
          to_title: target,
          context: contextAround(joined, start),
        })
      }
    }
  }

  const readListLine = (line: Line, isTask: boolean, inQuote: boolean) => {
    if (!inQuote && !isTask) {
      const observation = parseObservation(line)
      if (observation && observations.length < DERIVED_LIMITS.items)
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
  const codeBlanked = raw.split('')
  const blank = (child: MdNode) => {
    if (child.type === 'inlineCode') {
      for (let i = (child.position?.start.offset ?? 0) - start; i < (child.position?.end.offset ?? 0) - start; i++) {
        if (codeBlanked[i] !== '\n')
          codeBlanked[i] = ' '
      }
    }
    else if ('children' in child) {
      child.children.forEach(blank)
    }
  }
  blank(node)
  return {
    raw,
    codeBlanked: codeBlanked.join(''),
  }
}

function parseObservation({ raw, codeBlanked }: Line): Observation | null {
  const match = CATEGORY.exec(codeBlanked)
  if (!match?.[1])
    return null
  const category = match[1].trim()
  if (!category || category.length > DERIVED_LIMITS.label || TIMESTAMP_CATEGORY.test(category) || isTaskMarker(category))
    return null
  const content = match[0].length
  const text = joinBlockLines(raw.slice(content))
  if (text.length > DERIVED_LIMITS.text)
    return null
  const tags = codeBlanked.slice(content).split(/\s+/).filter(word => word.startsWith('#')).flatMap(word => word.split('#').filter(Boolean))
  return {
    category,
    text,
    tags: [
      ...new Set(tags.filter(tag => tag.length <= DERIVED_LIMITS.label)),
    ].slice(0, DERIVED_LIMITS.items),
  }
}

function isTaskMarker(category: string): boolean {
  return category.length === 1 && (category === 'x' || category === 'X' || !/[\p{L}\p{N}]/u.test(category))
}

function parseRelation({ raw, codeBlanked }: Line): Link | null {
  const [span] = wikilinkSpans(codeBlanked)
  if (!span)
    return null
  const rel = relationType(codeBlanked.slice(0, span.start).trim())
  if (!rel)
    return null
  const target = linkTarget(raw.slice(span.start + 2, span.closeAt))
  if (!target)
    return null
  const after = codeBlanked.slice(span.closeAt + 2).trim()
  if (after && !isSingleParenthesized(after))
    return null
  const context = after
    ? joinBlockLines(raw.slice(span.closeAt + 2).trim().slice(1, -1))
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

function wikilinkSpans(text: string): { start: number, closeAt: number }[] {
  const spans: { start: number, closeAt: number }[] = []
  let start = text.indexOf('[[')
  while (start !== -1) {
    if (isEscaped(text, start)) {
      start = text.indexOf('[[', start + 2)
      continue
    }
    let depth = 1
    let pos = start + 2
    let closeAt = -1
    while (pos < text.length) {
      if (text.startsWith('[[', pos) && !isEscaped(text, pos)) {
        depth++
        pos += 2
      }
      else if (text.startsWith(']]', pos) && !isEscaped(text, pos)) {
        depth--
        if (depth === 0) {
          closeAt = pos
          break
        }
        pos += 2
      }
      else {
        pos++
      }
    }
    if (closeAt === -1)
      break
    spans.push({ start, closeAt })
    start = text.indexOf('[[', closeAt + 2)
  }
  return spans
}

function isEscaped(text: string, position: number): boolean {
  let slashes = 0
  for (let i = position - 1; i >= 0 && text[i] === '\\'; i--)
    slashes++
  return slashes % 2 === 1
}

function linkTarget(inner: string): string {
  return joinBlockLines(inner.split('|')[0] ?? '')
}

function contextAround({ text, offsets }: JoinedText, start: number): string {
  const offset = offsets[start]!
  const from = Math.max(0, offset - CONTEXT_BEFORE)
  return text.slice(from, offset + CONTEXT_AFTER).trim()
}

interface JoinedText {
  text: string
  // offsets[i] is the length of the joined text of raw.slice(0, i).
  offsets: Uint32Array
}

// Joins the lines of a block: a line break with the indent and quote markers after it, and each run of whitespace, become
// one space, without a space at the start or end. One pass, so that each link of a long line costs no more than a lookup.
function joinWithOffsets(raw: string): JoinedText {
  const offsets = new Uint32Array(raw.length + 1)
  const out: string[] = []
  let length = 0
  let afterBreak = false
  let pending = false
  for (let i = 0; i < raw.length; i++) {
    offsets[i] = length
    const char = raw[i]!
    const marker: boolean = afterBreak && (char === '\t' || char === ' ' || char === '>')
    afterBreak = char === '\n' || marker
    if (marker || /\s/u.test(char)) {
      pending = length > 0
      continue
    }
    if (pending) {
      out.push(' ')
      length++
      pending = false
    }
    out.push(char)
    length++
  }
  offsets[raw.length] = length
  return {
    text: out.join(''),
    offsets,
  }
}

function joinBlockLines(text: string): string {
  return joinWithOffsets(text).text
}
