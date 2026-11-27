import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod'
import { DIMENSIONS } from './cache.ts'

export const BATCH_SIZE = 50

const outputSchema = z.object({
  data: z.array(z.array(z.number()).length(DIMENSIONS)),
})

export type Embed = (texts: string[]) => Promise<number[][]>

export function parseEmbedOutput(stdout: string, expected: number, model: string): number[][] {
  const { data } = outputSchema.parse(JSON.parse(stdout))
  if (data.length !== expected)
    throw new Error(`${model} returned ${data.length} embeddings for ${expected} texts`)
  return data
}

export function cfEmbed(cfBinary: string, model: string): Embed {
  return async (texts) => {
    const dir = await mkdtemp(join(tmpdir(), 'kioku-eval-'))
    try {
      const body = join(dir, 'body.json')
      await writeFile(body, JSON.stringify({ text: texts }))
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
      return parseEmbedOutput(stdout, texts.length, model)
    }
    finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}

export async function embedAll(texts: string[], embed: Embed, onBatch: (done: number) => void = () => {}): Promise<number[][]> {
  const vectors: number[][] = []
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    vectors.push(...await embed(texts.slice(start, start + BATCH_SIZE)))
    onBatch(vectors.length)
  }
  return vectors
}
