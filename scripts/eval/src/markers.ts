import { z } from 'zod'

const reportSchema = z.record(z.string(), z.string())

export type RerankPair = [query: string, text: string]

export interface EvalOutput {
  used: string[]
  missing: string[]
  rerankUsed: string[]
  rerankMissing: RerankPair[]
  report: Record<string, string> | null
}

const MARKER = /^KIOKU_EVAL_(USED|MISSING|RERANK_USED|RERANK_MISSING|REPORT) (.*)$/
const pairSchema = z.tuple([
  z.string(),
  z.string(),
])

export function parseEvalOutput(stdout: string): EvalOutput {
  const output: EvalOutput = {
    used: [],
    missing: [],
    rerankUsed: [],
    rerankMissing: [],
    report: null,
  }
  for (const line of stdout.split('\n')) {
    const match = MARKER.exec(line.trimEnd())
    if (!match)
      continue
    const value: unknown = JSON.parse(match[2]!)
    if (match[1] === 'USED')
      output.used = z.array(z.string()).parse(value)
    else if (match[1] === 'MISSING')
      output.missing.push(z.string().parse(value))
    else if (match[1] === 'RERANK_USED')
      output.rerankUsed = z.array(z.string()).parse(value)
    else if (match[1] === 'RERANK_MISSING')
      output.rerankMissing.push(pairSchema.parse(value))
    else
      output.report = reportSchema.parse(value)
  }
  return output
}
