export const memoryScopes = ['memory:read', 'memory:write', 'memory:admin'] as const

export type MemoryScope = typeof memoryScopes[number]

export const defaultScopes: readonly MemoryScope[] = ['memory:read', 'memory:write']

const implied: Record<MemoryScope, readonly MemoryScope[]> = {
  'memory:read': ['memory:read'],
  'memory:write': ['memory:read', 'memory:write'],
  'memory:admin': ['memory:read', 'memory:write', 'memory:admin'],
}

export function isMemoryScope(scope: string): scope is MemoryScope {
  return (memoryScopes as readonly string[]).includes(scope)
}

export function hasScopes(granted: readonly string[], needed: readonly MemoryScope[]): boolean {
  const effective = new Set(granted.filter(isMemoryScope).flatMap(scope => implied[scope]))
  return needed.every(scope => effective.has(scope))
}
