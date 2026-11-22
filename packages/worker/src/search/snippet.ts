import { keywordTerms } from './query'

const LINE_MAX = 200
const LINES = 2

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

export function snippetLines(body: string, query: string): string[] {
  const terms = keywordTerms(query.toLowerCase())
  const lines = body.split('\n').map(line => line.trim()).filter(line => line.length > 0)
  const matching: string[] = []
  for (const line of lines) {
    const lower = line.toLowerCase()
    const hit = terms.map(term => lower.indexOf(term)).filter(index => index >= 0)
    if (hit.length > 0) {
      matching.push(clip(line, [
        ...lower.slice(0, Math.min(...hit)),
      ].length))
    }
    if (matching.length === LINES)
      break
  }
  return matching.length > 0
    ? matching
    : lines.slice(0, 1).map(line => clip(line, 0))
}
