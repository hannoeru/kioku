import type { Match } from '../src/checks.ts'
import type { QueryCase } from '../src/filters.ts'
import { describe, expect, it } from 'vitest'
import { checkCase, expectedIds } from '../src/checks.ts'
import { probeVectors } from '../src/fixtures.ts'

const vectors = probeVectors()
const activePersonal: QueryCase = {
  name: 'personal active',
  namespace: 'personal',
  filter: { status: 'active' },
}

function matchesFor(ids: string[]): Match[] {
  return ids.map((id) => {
    const v = vectors.find(vector => vector.id === id)!
    return {
      id,
      namespace: v.namespace,
      metadata: { ...v.metadata },
    }
  })
}

describe('checkCase', () => {
  it('passes when the result is exactly the expected set', () => {
    const result = checkCase(activePersonal, vectors, matchesFor(expectedIds(activePersonal, vectors)))
    expect(result.problems).toEqual([])
    expect(result.returned).toEqual(result.expected)
  })

  it('flags a vector from the other namespace', () => {
    const ids = [
      ...expectedIds(activePersonal, vectors),
      'work-00',
    ]
    const result = checkCase(activePersonal, vectors, matchesFor(ids))
    expect(result.problems).toContain('work-00: crossed namespace, belongs to work')
  })

  it('flags a response namespace that differs from the query namespace', () => {
    const matches = matchesFor(expectedIds(activePersonal, vectors))
    matches[0]!.namespace = 'work'
    expect(checkCase(activePersonal, vectors, matches).problems).toEqual([`${matches[0]!.id}: response says namespace work`])
  })

  it('flags a match whose metadata breaks the filter, which shows a dropped filter', () => {
    const superseded = vectors.find(v => v.namespace === 'personal' && v.metadata.status === 'superseded')!
    const ids = [
      ...expectedIds(activePersonal, vectors),
      superseded.id,
    ]
    expect(checkCase(activePersonal, vectors, matchesFor(ids)).problems).toEqual([`${superseded.id}: metadata does not match the filter`])
  })

  it('flags expected vectors that the query did not return', () => {
    const [first, ...rest] = expectedIds(activePersonal, vectors)
    expect(checkCase(activePersonal, vectors, matchesFor(rest)).problems).toEqual([`missing expected ids: ${first}`])
  })

  it('flags unknown and duplicate ids', () => {
    const ids = expectedIds(activePersonal, vectors)
    const matches = [
      ...matchesFor([...ids, ids[0]!]),
      { id: 'stranger' },
    ]
    expect(checkCase(activePersonal, vectors, matches).problems).toEqual(['stranger: not a probe vector', 'duplicate ids in the result'])
  })

  it('checks the fixture metadata when the response has no metadata', () => {
    const superseded = vectors.find(v => v.namespace === 'personal' && v.metadata.status === 'superseded')!
    const matches = [
      ...matchesFor(expectedIds(activePersonal, vectors)),
      { id: superseded.id },
    ]
    expect(checkCase(activePersonal, vectors, matches).problems).toEqual([`${superseded.id}: metadata does not match the filter`])
  })
})
