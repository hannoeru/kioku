import type { MemoryScope } from '../api/types'

export const scopeDescriptions: Record<MemoryScope, string> = {
  'memory:read': 'Search and read notes',
  'memory:write': 'Write, edit and archive notes',
  'memory:admin': 'Also delete notes for good and manage collections',
}

export function scopeItems(scopes: readonly MemoryScope[]) {
  return scopes.map(scope => ({ value: scope, label: scope, description: scopeDescriptions[scope] }))
}
