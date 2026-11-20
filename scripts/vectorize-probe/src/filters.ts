import type { Vault } from './fixtures.ts'

type Scalar = string | number | boolean | null

export interface Operators {
  $eq?: Scalar
  $ne?: Scalar
  $in?: Scalar[]
  $nin?: Scalar[]
  $lt?: string | number
  $lte?: string | number
  $gt?: string | number
  $gte?: string | number
}

export type Filter = Record<string, Scalar | Operators>

export interface QueryCase {
  name: string
  namespace: Vault
  filter?: Filter
}

export function prefixRange(prefix: string): Operators {
  if (prefix === '')
    throw new Error('prefix must not be empty')
  const last = prefix.codePointAt(prefix.length - 1)!
  return { $gte: prefix, $lt: prefix.slice(0, -1) + String.fromCodePoint(last + 1) }
}

function compare(actual: unknown, op: keyof Operators, expected: unknown): boolean {
  switch (op) {
    case '$eq': return actual === expected
    case '$ne': return actual !== expected
    case '$in': return (expected as Scalar[]).includes(actual as Scalar)
    case '$nin': return !(expected as Scalar[]).includes(actual as Scalar)
  }
  if (typeof actual !== typeof expected)
    return false
  const a = actual as string | number
  const e = expected as string | number
  switch (op) {
    case '$lt': return a < e
    case '$lte': return a <= e
    case '$gt': return a > e
    case '$gte': return a >= e
  }
}

export function matchesFilter(metadata: Record<string, unknown>, filter: Filter | undefined): boolean {
  if (!filter)
    return true
  return Object.entries(filter).every(([key, condition]) => {
    const actual = metadata[key]
    if (condition === null || typeof condition !== 'object')
      return actual === condition
    return Object.entries(condition).every(([op, expected]) => compare(actual, op as keyof Operators, expected))
  })
}

export const KIOKU_PREFIX = 'projects/kioku/'

export const QUERY_CASES: QueryCase[] = [
  { name: 'personal, namespace only', namespace: 'personal' },
  { name: 'work, namespace only', namespace: 'work' },
  {
    name: 'personal, status = active',
    namespace: 'personal',
    filter: {
      status: { $eq: 'active' },
    },
  },
  {
    name: 'work, type $in [decision, preference]',
    namespace: 'work',
    filter: {
      type: {
        $in: ['decision', 'preference'],
      },
    },
  },
  {
    name: `personal, path_prefix starts with ${KIOKU_PREFIX}`,
    namespace: 'personal',
    filter: {
      path_prefix: prefixRange(KIOKU_PREFIX),
    },
  },
  {
    name: 'work, search shape: status + type $in + path_prefix',
    namespace: 'work',
    filter: {
      status: 'active',
      type: {
        $in: ['fact', 'decision', 'project', 'note'],
      },
      path_prefix: prefixRange(KIOKU_PREFIX),
    },
  },
]
