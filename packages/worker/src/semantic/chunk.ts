export const CHUNK_MIN_TOKENS = 400
export const CHUNK_MAX_TOKENS = 800

// `lines` is the range of body lines that holds the chunk text: 0-based, the end excluded.
export interface Chunk {
  idx: number
  text: string
  lines: [number, number]
}

interface Located {
  text: string
  line: number
}

interface Piece extends Located {
  section: boolean
  joiner: string
}

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]/u
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/u
const FENCE = /^ {0,3}(`{3,}|~{3,})/u
const STOP = /[。！？!?]/u
const CLOSE = /[」』）)"'\s]/u
const PARAGRAPH_BREAK = /\n[ \t]*\n/gu

export function estimateTokens(text: string): number {
  let wide = 0
  let narrow = 0
  for (const char of text) {
    if (WIDE.test(char))
      wide++
    else
      narrow++
  }
  return wide + Math.ceil(narrow / 4)
}

export function embeddingText(title: string, text: string): string {
  return text === ''
    ? title
    : `${title}\n\n${text}`
}

function newlines(text: string): number {
  return text.split('\n').length - 1
}

// The trimmed text of `raw`, which starts at body line `line`, with the body line of its first character.
function located(raw: string, line: number): Located {
  const lead = raw.length - raw.trimStart().length
  return {
    text: raw.trim(),
    line: line + newlines(raw.slice(0, lead)),
  }
}

function sections(body: string): Located[] {
  const out: Located[] = []
  let current: string[] = []
  let start = 0
  let fence: string | null = null
  for (const [at, line] of body.replace(/\r\n?/gu, '\n').split('\n').entries()) {
    const marker = FENCE.exec(line)?.[1]
    if (fence === null && marker) {
      fence = marker
    }
    else if (fence !== null && marker && marker[0] === fence[0] && marker.length >= fence.length) {
      fence = null
    }
    else if (fence === null && HEADING.test(line) && current.some(text => text.trim() !== '')) {
      out.push(located(current.join('\n'), start))
      current = []
      start = at
    }
    current.push(line)
  }
  out.push(located(current.join('\n'), start))
  return out.filter(section => section.text !== '')
}

function hardSplit(text: string): string[] {
  const out: string[] = []
  let current = ''
  for (const char of text) {
    if (current !== '' && estimateTokens(current + char) > CHUNK_MAX_TOKENS) {
      out.push(current)
      current = ''
    }
    current += char
  }
  if (current !== '')
    out.push(current)
  return out
}

// The sentences of a paragraph, in order. Joined, they give the paragraph unchanged.
function sentences(paragraph: string): string[] {
  const chars = [
    ...paragraph,
  ]
  const out: string[] = []
  let start = 0
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at]!
    const next = chars[at + 1]
    if (!STOP.test(char) && !(char === '.' && (next === undefined || /\s/u.test(next))))
      continue
    while (at + 1 < chars.length && (STOP.test(chars[at + 1]!) || CLOSE.test(chars[at + 1]!)))
      at++
    out.push(chars.slice(start, at + 1).join(''))
    start = at + 1
  }
  if (start < chars.length)
    out.push(chars.slice(start).join(''))
  return out.flatMap(sentence => estimateTokens(sentence) > CHUNK_MAX_TOKENS
    ? hardSplit(sentence)
    : [sentence])
}

function paragraphs(section: Located): Located[] {
  const out: Located[] = []
  let start = 0
  for (const match of [
    ...section.text.matchAll(PARAGRAPH_BREAK),
    undefined,
  ]) {
    const end = match?.index ?? section.text.length
    out.push(located(section.text.slice(start, end), section.line + newlines(section.text.slice(0, start))))
    if (match)
      start = end + match[0].length
  }
  return out.filter(paragraph => paragraph.text !== '')
}

function pieces(section: Located): Piece[] {
  if (estimateTokens(section.text) <= CHUNK_MAX_TOKENS) {
    return [
      { ...section, section: true, joiner: '\n\n' },
    ]
  }
  return paragraphs(section).flatMap((paragraph, index) => {
    const first = index === 0
    if (estimateTokens(paragraph.text) <= CHUNK_MAX_TOKENS) {
      return [
        { ...paragraph, section: first, joiner: '\n\n' },
      ]
    }
    let offset = 0
    return sentences(paragraph.text).map((text, at) => {
      const { line } = located(text, paragraph.line + newlines(paragraph.text.slice(0, offset)))
      offset += text.length
      return {
        text,
        line,
        section: first && at === 0,
        joiner: at === 0
          ? '\n\n'
          : '',
      }
    })
  })
}

const endLine = (piece: Located) => piece.line + newlines(piece.text.trim()) + 1

// Pieces join with a blank line or nothing, so the chunk text can differ from the body between pieces. The line range comes from the pieces.
export function chunkBody(body: string): Chunk[] {
  const chunks: Chunk[] = []
  let current = ''
  let lines: [number, number] = [0, 1]
  const flush = () => chunks.push({
    idx: chunks.length,
    text: current.trim(),
    lines,
  })
  for (const piece of sections(body).flatMap(pieces)) {
    const joined = current === ''
      ? piece.text
      : current + piece.joiner + piece.text
    const full = estimateTokens(joined) > CHUNK_MAX_TOKENS
    const boundary = piece.section && estimateTokens(current) >= CHUNK_MIN_TOKENS
    if (current !== '' && (full || boundary)) {
      flush()
      current = piece.text
      lines = [
        piece.line,
        endLine(piece),
      ]
    }
    else {
      lines = [
        current === ''
          ? piece.line
          : lines[0],
        endLine(piece),
      ]
      current = joined
    }
  }
  if (current.trim() !== '' || chunks.length === 0)
    flush()
  return chunks
}

export async function chunkHash(model: string, text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${model}\n${text}`))
  return [
    ...new Uint8Array(digest),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
