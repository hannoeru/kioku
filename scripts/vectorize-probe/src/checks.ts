import type { QueryCase } from './filters.ts'
import type { ProbeVector } from './fixtures.ts'
import { matchesFilter } from './filters.ts'

export interface Match {
  id: string
  namespace?: string
  metadata?: Record<string, unknown>
}

export interface CaseResult {
  name: string
  expected: string[]
  returned: string[]
  problems: string[]
}

export function expectedIds(queryCase: QueryCase, vectors: ProbeVector[]): string[] {
  return vectors
    .filter(v => v.namespace === queryCase.namespace && matchesFilter({ ...v.metadata }, queryCase.filter))
    .map(v => v.id)
    .sort()
}

export function checkCase(queryCase: QueryCase, vectors: ProbeVector[], matches: Match[]): CaseResult {
  const byId = new Map(vectors.map(v => [v.id, v]))
  const expected = expectedIds(queryCase, vectors)
  const returned = matches.map(m => m.id).sort()
  const problems: string[] = []

  for (const match of matches) {
    const source = byId.get(match.id)
    if (!source) {
      problems.push(`${match.id}: not a probe vector`)
      continue
    }
    if (source.namespace !== queryCase.namespace)
      problems.push(`${match.id}: crossed namespace, belongs to ${source.namespace}`)
    if (match.namespace !== undefined && match.namespace !== queryCase.namespace)
      problems.push(`${match.id}: response says namespace ${match.namespace}`)
    if (!matchesFilter(match.metadata ?? { ...source.metadata }, queryCase.filter))
      problems.push(`${match.id}: metadata does not match the filter`)
  }

  if (new Set(returned).size !== returned.length)
    problems.push('duplicate ids in the result')

  const missing = expected.filter(id => !returned.includes(id))
  if (missing.length > 0)
    problems.push(`missing expected ids: ${missing.join(', ')}`)

  return {
    name: queryCase.name,
    expected,
    returned,
    problems,
  }
}
