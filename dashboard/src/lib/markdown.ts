import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

const processor = unified().use(remarkParse).use(remarkGfm)

export type MdRoot = ReturnType<typeof processor.parse>
export type MdNode = MdRoot | MdRoot['children'][number]

export function parseMarkdown(body: string): MdRoot {
  return processor.parse(body)
}

const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function safeHref(url: string): string | undefined {
  const parsed = URL.parse(url)
  return parsed && SAFE_PROTOCOLS.has(parsed.protocol)
    ? parsed.href
    : undefined
}

export type TextPiece
  = | { kind: 'text', text: string }
    | { kind: 'wikilink', target: string, label: string }

const WIKILINK = /\[\[([^[\]]+)\]\]/gu

export function splitWikilinks(text: string): TextPiece[] {
  const pieces: TextPiece[] = []
  let last = 0
  for (const match of text.matchAll(WIKILINK)) {
    const [whole, inner = ''] = match
    const [rawTarget = '', rawLabel] = inner.split('|')
    const target = rawTarget.replace(/\s+/gu, ' ').trim()
    if (!target)
      continue
    if (match.index > last) {
      pieces.push({
        kind: 'text',
        text: text.slice(last, match.index),
      })
    }
    pieces.push({ kind: 'wikilink', target, label: rawLabel?.trim() || target })
    last = match.index + whole.length
  }
  if (last < text.length) {
    pieces.push({
      kind: 'text',
      text: text.slice(last),
    })
  }
  return pieces
}

const CATEGORY = /^\[([^[\]()]+)\]\s+(?=\S)/u

export function observationCategory(text: string): { category: string, rest: string } | undefined {
  const match = CATEGORY.exec(text)
  return match?.[1]
    ? {
        category: match[1],
        rest: text.slice(match[0].length),
      }
    : undefined
}
