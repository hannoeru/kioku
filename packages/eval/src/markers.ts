import { z } from 'zod'

const reportSchema = z.record(z.string(), z.string())

const scoreSchema = z.object({
  recallAt5: z.number(),
  mrr: z.number(),
})

const baselineSchema = z.record(z.string(), z.object({
  overall: scoreSchema,
  byKind: z.record(z.string(), scoreSchema),
}))

export type Baseline = z.infer<typeof baselineSchema>

export interface EvalOutput {
  used: string[] | null
  missing: string[]
  report: Record<string, string> | null
  baseline: Baseline | null
}

const MARKER = /^KIOKU_EVAL_(USED|MISSING|REPORT|BASELINE) (.*)$/

export function parseEvalOutput(stdout: string): EvalOutput {
  const output: EvalOutput = {
    used: null,
    missing: [],
    report: null,
    baseline: null,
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
    else if (match[1] === 'REPORT')
      output.report = reportSchema.parse(value)
    else
      output.baseline = baselineSchema.parse(value)
  }
  return output
}
