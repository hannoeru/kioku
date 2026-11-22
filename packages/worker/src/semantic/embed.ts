import { z } from 'zod'

export const EMBEDDING_MODEL = '@cf/baai/bge-m3'
export const EMBEDDING_DIMENSIONS = 1024

const embeddingOutput = z.object({
  data: z.array(z.array(z.number()).length(EMBEDDING_DIMENSIONS)),
})

export async function embedTexts(ai: Ai, texts: string[]): Promise<number[][]> {
  if (texts.length === 0)
    return []
  const { data } = embeddingOutput.parse(await ai.run(EMBEDDING_MODEL, { text: texts }))
  if (data.length !== texts.length)
    throw new Error(`${EMBEDDING_MODEL} returned ${data.length} embeddings for ${texts.length} texts`)
  return data
}
