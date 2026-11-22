import { describe, expect, it } from 'vitest'
import { expectedIds } from '../src/checks.ts'
import { KIOKU_PREFIX, QUERY_CASES } from '../src/filters.ts'
import { DIMENSIONS, LONG_PATH, probeVectors, seededUnitVector, toNdjson, VECTORS_PER_VAULT } from '../src/fixtures.ts'

describe('seededUnitVector', () => {
  it('returns the same unit vector for the same seed and a different one for another seed', () => {
    const a = seededUnitVector(7)
    expect(a).toHaveLength(DIMENSIONS)
    expect(seededUnitVector(7)).toEqual(a)
    expect(seededUnitVector(8)).not.toEqual(a)
    expect(Math.hypot(...a)).toBeCloseTo(1, 10)
  })
})

describe('probeVectors', () => {
  const vectors = probeVectors()

  it('is deterministic', () => {
    expect(toNdjson(probeVectors())).toBe(toNdjson(vectors))
  })

  it('puts 15 vectors in each of the personal and work namespaces with unique short ids', () => {
    expect(vectors.filter(v => v.namespace === 'personal')).toHaveLength(VECTORS_PER_VAULT)
    expect(vectors.filter(v => v.namespace === 'work')).toHaveLength(VECTORS_PER_VAULT)
    expect(new Set(vectors.map(v => v.id)).size).toBe(vectors.length)
    for (const v of vectors)
      expect(new TextEncoder().encode(v.id).length).toBeLessThanOrEqual(64)
  })

  it('varies type, status and path_prefix inside each namespace', () => {
    for (const namespace of ['personal', 'work']) {
      const inVault = vectors.filter(v => v.namespace === namespace).map(v => v.metadata)
      expect(new Set(inVault.map(m => m.type)).size).toBeGreaterThanOrEqual(5)
      expect(new Set(inVault.map(m => m.status))).toEqual(new Set(['active', 'superseded']))
      expect(new Set(inVault.map(m => m.path_prefix)).size).toBe(5)
    }
  })

  it('includes a path longer than the 64-byte indexed string limit, and a sibling folder that shares the text prefix', () => {
    expect(new TextEncoder().encode(LONG_PATH).length).toBeGreaterThan(64)
    expect(LONG_PATH.startsWith(KIOKU_PREFIX)).toBe(true)
    expect(vectors.some(v => v.metadata.path_prefix === 'projects/kioku-old/')).toBe(true)
  })

  it('writes one JSON vector per ndjson line', () => {
    const lines = toNdjson(vectors).split('\n')
    expect(lines).toHaveLength(30)
    expect(JSON.parse(lines[0]!)).toEqual(vectors[0])
  })
})

describe('query cases against the fixtures', () => {
  const vectors = probeVectors()

  it('gives each filtered case a non-empty expected set that is smaller than its namespace', () => {
    for (const queryCase of QUERY_CASES.filter(c => c.filter)) {
      const expected = expectedIds(queryCase, vectors)
      const namespaceSize = vectors.filter(v => v.namespace === queryCase.namespace).length
      expect(expected.length, queryCase.name).toBeGreaterThan(0)
      expect(expected.length, queryCase.name).toBeLessThan(namespaceSize)
    }
  })

  it('expects the long path and the nested folder in the prefix case, but not projects/kioku-old/', () => {
    const prefixCase = QUERY_CASES.find(c => c.name.includes('path_prefix starts with'))!
    const paths = new Set(expectedIds(prefixCase, vectors).map(id => vectors.find(v => v.id === id)!.metadata.path_prefix))
    expect(paths).toEqual(new Set([KIOKU_PREFIX, 'projects/kioku/spikes/', LONG_PATH]))
  })
})
