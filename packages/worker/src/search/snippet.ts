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

// The body lines of a chunk, found by its first line. A chunk from an older version of the note can be missing from the body.
function chunkLines(body: string, lines: string[], chunk: string): [number, number] | undefined {
  const first = chunk.split('\n').map(line => line.trim()).find(line => line.length > 0)
  const at = first === undefined
    ? -1
    : body.indexOf(first)
  if (at < 0)
    return undefined
  const from = body.slice(0, at).split('\n').length - 1
  return [
    from,
    Math.min(lines.length, from + chunk.split('\n').length),
  ]
}

// Up to two body lines that contain a term, or the first line. `line` is the 1-based body line of the first snippet line.
// With the best chunk of a vector hit, only the lines of that chunk count.
export function snippetOf(body: string, terms: readonly string[], chunk?: string): Snippet {
  const lines = body.split('\n')
  const [from, to] = (chunk && chunkLines(body, lines, chunk)) || [0, lines.length]
  const wanted = terms.map(term => term.toLowerCase()).filter(term => term.length > 0)
  const found: { at: number, text: string }[] = []
  let first: number | undefined
  for (let at = from; at < to && found.length < LINES; at++) {
    const line = lines[at]!.trim()
    if (line.length === 0)
      continue
    first ??= at
    const lower = line.toLowerCase()
    const hits = wanted.map(term => lower.indexOf(term)).filter(index => index >= 0)
    if (hits.length > 0) {
      found.push({
        at,
        text: clip(line, [
          ...lower.slice(0, Math.min(...hits)),
        ].length),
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
