import { z } from 'zod'

const reportSchema = z.record(z.string(), z.string())

export interface EvalOutput {
  used: string[] | null
  missing: string[]
  report: Record<string, string> | null
}

const MARKER = /^KIOKU_EVAL_(USED|MISSING|REPORT) (.*)$/

export function parseEvalOutput(stdout: string): EvalOutput {
  const output: EvalOutput = { used: null, missing: [], report: null }
  for (const line of stdout.split('\n')) {
    const match = MARKER.exec(line.trimEnd())
    if (!match)
      continue
    const value: unknown = JSON.parse(match[2]!)
    if (match[1] === 'USED')
      output.used = z.array(z.string()).parse(value)
    else if (match[1] === 'MISSING')
      output.missing.push(z.string().parse(value))
    else
      output.report = reportSchema.parse(value)
  }
  return output
}
