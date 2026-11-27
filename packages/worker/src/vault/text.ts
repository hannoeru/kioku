import { sha256Hex } from '../auth/crypto'

const encoder = new TextEncoder()

export function byteLength(text: string): number {
  return encoder.encode(text).byteLength
}

function normalizeTitle(title: string): string {
  return title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}

function normalizeBody(body: string): string {
  return body.normalize('NFC').replace(/\r\n?/gu, '\n').split('\n').map(line => line.trimEnd()).join('\n').trim()
}

export function contentHash(title: string, body: string): Promise<string> {
  return sha256Hex(`${normalizeTitle(title)}\n\n${normalizeBody(body)}`)
}

const SLUG_MAX = 80

export function slugify(title: string): string {
  const slug = [
    ...title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/gu, ''),
  ]
    .slice(0, SLUG_MAX)
    .join('')
    .replace(/-+$/u, '')
  return slug.length > 0
    ? slug
    : 'untitled'
}

function trigrams(text: string): Set<string> {
  const chars = [
    ...` ${normalizeTitle(text)} `,
  ]
  const grams = new Set<string>()
  for (let index = 0; index + 3 <= chars.length; index++)
    grams.add(chars.slice(index, index + 3).join(''))
  return grams
}

export function titleSimilarity(a: string, b: string): number {
  const left = trigrams(a)
  const right = trigrams(b)
  let shared = 0
  for (const gram of left) {
    if (right.has(gram))
      shared++
  }
  const union = left.size + right.size - shared
  return union === 0
    ? 0
    : shared / union
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}
