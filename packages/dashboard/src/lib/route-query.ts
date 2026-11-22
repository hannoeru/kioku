import type { LocationQuery, LocationQueryValue } from 'vue-router'

type Value = LocationQueryValue | LocationQueryValue[] | undefined

export function queryText(value: Value): string | undefined {
  const first = Array.isArray(value)
    ? value[0]
    : value
  return typeof first === 'string' && first.length > 0
    ? first
    : undefined
}

export function queryChoice<T extends string>(value: Value, allowed: readonly T[]): T | undefined {
  const text = queryText(value)
  return allowed.find(choice => choice === text)
}

export function cleanQuery(query: Record<string, string | undefined>): LocationQuery {
  const clean: LocationQuery = {}
  for (const [key, value] of Object.entries(query)) {
    if (value)
      clean[key] = value
  }
  return clean
}
