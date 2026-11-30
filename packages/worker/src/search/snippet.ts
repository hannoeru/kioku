import type { BodyLineSpan } from '../semantic/chunk'
import { searchKey } from './key'

const LINE_MAX = 200
const LINES = 2

export interface Snippet {
  line: number
  snippet: string[]
}

function clip(line: string, at: number): string {
  const chars = [...line]
  if (chars.length <= LINE_MAX)
    return line
  const start = Math.max(0, Math.min(at - LINE_MAX / 4, chars.length - LINE_MAX))
  const text = chars.slice(start, start + LINE_MAX).join('')
  return `${start > 0
    ? '…'
    : ''}${text}${start + LINE_MAX < chars.length
    ? '…'
    : ''}`
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

function firstHit(line: string, keys: readonly string[]): number | undefined {
  let key = ''
  const rawAt: number[] = []
  let at = 0
  for (const { segment } of graphemes.segment(line)) {
    const part = searchKey(segment)
    key += part
    for (let unit = 0; unit < part.length; unit++)
      rawAt.push(at)
    at += [...segment].length
  }
  const hits = keys.map(term => key.indexOf(term)).filter(index => index >= 0)
  return hits.length > 0
    ? rawAt[Math.min(...hits)]
    : undefined
}

export function snippetOf(body: string, keys: readonly string[], range?: BodyLineSpan): Snippet {
  const lines = body.split('\n')
  const [from, to] = range ?? [0, lines.length]
  const wanted = keys.filter(term => term.length > 0)
  const found: { at: number, text: string }[] = []
  let first: number | undefined
  for (let at = from; at < to && found.length < LINES; at++) {
    const line = lines[at]!.trim()
    if (line.length === 0)
      continue
    first ??= at
    const hit = firstHit(line, wanted)
    if (hit !== undefined) {
      found.push({
        at,
        text: clip(line, hit),
      })
    }
  }
  if (found.length > 0) {
    return {
      line: found[0]!.at + 1,
      snippet: found.map(hit => hit.text),
    }
  }
  return first === undefined
    ? { line: 1, snippet: [] }
    : {
        line: first + 1,
        snippet: [
          clip(lines[first]!.trim(), 0),
        ],
      }
}
