export const CHUNK_MIN_TOKENS = 400
export const CHUNK_MAX_TOKENS = 800

export interface Chunk {
  idx: number
  text: string
}

interface Piece {
  text: string
  section: boolean
  joiner: string
}

const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303F\uFF00-\uFFEF]/u
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/u
const FENCE = /^ {0,3}(`{3,}|~{3,})/u
const STOP = /[。！？!?]/u
const CLOSE = /[」』）)"'\s]/u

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

function sections(body: string): string[] {
  const out: string[] = []
  let current: string[] = []
  let fence: string | null = null
  for (const line of body.replace(/\r\n?/gu, '\n').split('\n')) {
    const marker = FENCE.exec(line)?.[1]
    if (fence === null && marker) {
      fence = marker
    }
    else if (fence !== null && marker && marker[0] === fence[0] && marker.length >= fence.length) {
      fence = null
    }
    else if (fence === null && HEADING.test(line) && current.some(text => text.trim() !== '')) {
      out.push(current.join('\n'))
      current = []
    }
    current.push(line)
  }
  out.push(current.join('\n'))
  return out.map(text => text.trim()).filter(text => text !== '')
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

function pieces(section: string): Piece[] {
  if (estimateTokens(section) <= CHUNK_MAX_TOKENS) {
    return [
      { text: section, section: true, joiner: '\n\n' },
    ]
  }
  return section.split(/\n[ \t]*\n/u).map(text => text.trim()).filter(text => text !== '').flatMap((paragraph, index) => {
    const first = index === 0
    if (estimateTokens(paragraph) <= CHUNK_MAX_TOKENS) {
      return [
        { text: paragraph, section: first, joiner: '\n\n' },
      ]
    }
    return sentences(paragraph).map((text, at) => ({
      text,
      section: first && at === 0,
      joiner: at === 0
        ? '\n\n'
        : '',
    }))
  })
}

export function chunkBody(body: string): Chunk[] {
  const texts: string[] = []
  let current = ''
  for (const piece of sections(body).flatMap(pieces)) {
    const joined = current === ''
      ? piece.text
      : current + piece.joiner + piece.text
    const full = estimateTokens(joined) > CHUNK_MAX_TOKENS
    const boundary = piece.section && estimateTokens(current) >= CHUNK_MIN_TOKENS
    if (current !== '' && (full || boundary)) {
      texts.push(current.trim())
      current = piece.text
    }
    else {
      current = joined
    }
  }
  if (current.trim() !== '' || texts.length === 0)
    texts.push(current.trim())
  return texts.map((text, idx) => ({ idx, text }))
}

export async function chunkHash(model: string, text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${model}\n${text}`))
  return [
    ...new Uint8Array(digest),
  ].map(byte => byte.toString(16).padStart(2, '0')).join('')
}
