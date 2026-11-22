import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { DIMENSIONS, MODEL, RERANK_MODEL } from './cache.ts'

export const BATCH_SIZE = 50
export const RERANK_BATCH_SIZE = 20

const outputSchema = z.object({
  data: z.array(z.array(z.number()).length(DIMENSIONS)),
})

export type Embed = (texts: string[]) => Promise<number[][]>

export function parseEmbedOutput(stdout: string, expected: number): number[][] {
  const { data } = outputSchema.parse(JSON.parse(stdout))
  if (data.length !== expected)
    throw new Error(`${MODEL} returned ${data.length} embeddings for ${expected} texts`)
  return data
}

async function cfRun(cfBinary: string, model: string, input: unknown): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'kioku-eval-'))
  try {
    const body = join(dir, 'body.json')
    await writeFile(body, JSON.stringify(input))
    const { stdout } = await promisify(execFile)(cfBinary, [
      'ai',
      'run',
      model,
      '--body',
      `@${body}`,
    ], {
      cwd: dir,
      maxBuffer: 256 * 1024 * 1024,
    })
    return stdout
  }
  finally {
    await rm(dir, { recursive: true, force: true })
  }
}

export function cfEmbed(cfBinary: string): Embed {
  return async texts => parseEmbedOutput(await cfRun(cfBinary, MODEL, { text: texts }), texts.length)
}

const rerankOutputSchema = z.object({
  response: z.array(z.object({
    id: z.int().nonnegative(),
    score: z.number(),
  })),
})

export type Rerank = (query: string, texts: string[]) => Promise<number[]>

export function parseRerankOutput(stdout: string, expected: number): number[] {
  const { response } = rerankOutputSchema.parse(JSON.parse(stdout))
  const scores = Array.from<number | undefined>({ length: expected })
  for (const { id, score } of response)
    scores[id] = score
  if (scores.includes(undefined))
    throw new Error(`${RERANK_MODEL} returned ${response.length} scores for ${expected} texts`)
  return scores as number[]
}

export function cfRerank(cfBinary: string): Rerank {
  return async (query, texts) => parseRerankOutput(await cfRun(cfBinary, RERANK_MODEL, {
    query,
    contexts: texts.map(text => ({ text })),
    top_k: texts.length,
  }), texts.length)
}

export async function rerankAll(pairs: [query: string, text: string][], rerank: Rerank, onBatch: (done: number) => void = () => {}): Promise<number[]> {
  const byQuery = new Map<string, number[]>()
  pairs.forEach(([query], index) => byQuery.set(query, [
    ...byQuery.get(query) ?? [],
    index,
  ]))
  const scores: number[] = []
  let done = 0
  for (const [query, indexes] of byQuery) {
    for (let start = 0; start < indexes.length; start += RERANK_BATCH_SIZE) {
      const batch = indexes.slice(start, start + RERANK_BATCH_SIZE)
      const found = await rerank(query, batch.map(index => pairs[index]![1]))
      batch.forEach((index, position) => {
        scores[index] = found[position]!
      })
      done += batch.length
      onBatch(done)
    }
  }
  return scores
}

export async function embedAll(texts: string[], embed: Embed, onBatch: (done: number) => void = () => {}): Promise<number[][]> {
  const vectors: number[][] = []
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    vectors.push(...await embed(texts.slice(start, start + BATCH_SIZE)))
    onBatch(vectors.length)
  }
  return vectors
}
