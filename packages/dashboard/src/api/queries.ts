import type { QueryClient } from '@tanstack/vue-query'
import type { Api } from './client'
import type { SessionResponse } from './types'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { useApi } from './client'

export const keys = {
  session: ['session'] as const,
  vaults: ['vaults'] as const,
  notes: (vault: string) => ['notes', vault] as const,
  search: (vault: string) => ['search', vault] as const,
  graph: (vault: string) => ['graph', vault] as const,
  note: (vault: string, id: string) => ['note', vault, id] as const,
  audit: (vault: string) => ['audit', vault] as const,
  vaultStatus: (vault: string) => ['vault-status', vault] as const,
  drift: (vault: string) => ['drift', vault] as const,
  health: ['health'] as const,
  tokens: ['tokens'] as const,
  clients: ['clients'] as const,
}

function sessionQuery(api: Api) {
  return {
    queryKey: keys.session,
    queryFn: () => api.session(),
    staleTime: Infinity,
  }
}

export function loadSession(queryClient: QueryClient, api: Api): Promise<SessionResponse> {
  return queryClient.ensureQueryData(sessionQuery(api))
}

export function useSession() {
  return useQuery({
    ...sessionQuery(useApi()),
    enabled: false,
  })
}

export function useVaults() {
  const api = useApi()
  return useQuery({
    queryKey: keys.vaults,
    queryFn: () => api.vaults().then(response => response.vaults),
  })
}

// The session lists the registered vaults for the router and the vault switcher, so a change to the
// registry reloads it as well.
export function useVaultsChanged() {
  const api = useApi()
  const queryClient = useQueryClient()
  return async () => {
    queryClient.setQueryData(keys.session, await api.session())
    await queryClient.invalidateQueries({ queryKey: keys.vaults })
  }
}

export function useNoteChanged() {
  const queryClient = useQueryClient()
  return (vault: string, id: string) => Promise.all([
    queryClient.invalidateQueries({
      queryKey: keys.note(vault, id),
    }),
    queryClient.invalidateQueries({
      queryKey: keys.notes(vault),
    }),
    queryClient.invalidateQueries({
      queryKey: keys.search(vault),
    }),
    queryClient.invalidateQueries({
      queryKey: keys.audit(vault),
    }),
    queryClient.invalidateQueries({
      queryKey: keys.graph(vault),
    }),
  ])
}
