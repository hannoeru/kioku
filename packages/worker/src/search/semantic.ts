import { embeddingText } from '../semantic/chunk'
import { embedTexts } from '../semantic/embed'

export const SEMANTIC_TIMEOUT_MS = 2000
const DEDUP_PARAGRAPH_CHARS = 2000

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`the embedding took more than ${ms} ms`)), ms)
  })
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer))
}

export async function embedQuery(ai: Ai, text: string): Promise<number[]> {
  const [vector] = await withTimeout(embedTexts(ai, [text]), SEMANTIC_TIMEOUT_MS)
  return vector!
}

export function dedupText(title: string, body: string): string {
  const paragraph = body.split(/\n\s*\n/u).map(part => part.trim()).find(part => part.length > 0) ?? ''
  return embeddingText(title, [
    ...paragraph,
  ].slice(0, DEDUP_PARAGRAPH_CHARS).join(''))
}
