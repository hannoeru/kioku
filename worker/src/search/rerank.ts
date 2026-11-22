import { z } from 'zod'
import { RANKING } from './fuse'

export const RERANK_MODEL = '@cf/baai/bge-reranker-base'

const rerankOutput = z.object({
  response: z.array(z.object({
    id: z.int().nonnegative(),
    score: z.number(),
  })),
})

export interface Rerankable {
  title: string
  snippet: string[]
  score: number
}

export function rerankText(result: Rerankable): string {
  return [
    result.title,
    ...result.snippet,
  ].join('\n')
}

export async function relevanceScores(ai: Ai, query: string, texts: string[]): Promise<number[]> {
  if (texts.length === 0)
    return []
  // The generated Ai_Cf_Baai_Bge_Reranker_Base_Input lacks the required `query` field.
  const input: AiModels[typeof RERANK_MODEL]['inputs'] & { query: string } = {
    query,
    contexts: texts.map(text => ({ text })),
    top_k: texts.length,
  }
  const { response } = rerankOutput.parse(await ai.run(RERANK_MODEL, input))
  const scores = Array.from<number | undefined>({ length: texts.length })
  for (const { id, score } of response)
    scores[id] = score
  if (scores.includes(undefined))
    throw new Error(`${RERANK_MODEL} returned ${response.length} scores for ${texts.length} texts`)
  return scores as number[]
}

export function blendedScore(fused: number, topFused: number, relevance: number, weight = RANKING.rerank.weight): number {
  return (1 - weight) * fused / topFused + weight * relevance
}

export async function rerank<T extends Rerankable>(ai: Ai, query: string, results: T[]): Promise<T[]> {
  const head = results.slice(0, RANKING.rerank.topN)
  const relevance = await relevanceScores(ai, query, head.map(rerankText))
  const topFused = Math.max(...results.map(result => result.score))
  return results
    .map((result, index) => ({
      ...result,
      score: Math.round(blendedScore(result.score, topFused, relevance[index] ?? 0) * 10_000) / 10_000,
    }))
    .sort((a, b) => b.score - a.score)
}
