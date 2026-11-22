import type { QueryClient } from '@tanstack/vue-query'
import type { MaybeRefOrGetter } from 'vue'
import type { Api } from './client'
import type { SessionResponse } from './types'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { toValue } from 'vue'
import { useApi } from './client'

export const keys = {
  session: ['session'] as const,
  vaults: ['vaults'] as const,
  notes: (vault: string) => ['notes', vault] as const,
  search: (vault: string) => ['search', vault] as const,
  note: (vault: string, id: string) => ['note', vault, id] as const,
  audit: (vault: string) => ['audit', vault] as const,
  drift: (vault: string) => ['drift', vault] as const,
  sync: (vault: string) => ['sync', vault] as const,
  tokens: ['tokens'] as const,
  clients: ['clients'] as const,
}

export function loadSession(queryClient: QueryClient, api: Api): Promise<SessionResponse> {
  return queryClient.ensureQueryData({
    queryKey: keys.session,
    queryFn: () => api.session(),
    staleTime: Infinity,
  })
}

export function useSession() {
  const api = useApi()
  return useQuery({
    queryKey: keys.session,
    queryFn: () => api.session(),
    staleTime: Infinity,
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

// TanStack Query skips interval refetches while the document is hidden (refetchIntervalInBackground is false).
export function useSyncStatus(vault: MaybeRefOrGetter<string>, { poll }: { poll?: number } = {}) {
  const api = useApi()
  return useQuery(() => ({
    queryKey: keys.sync(toValue(vault)),
    queryFn: () => api.syncStatus(toValue(vault)),
    refetchInterval: poll,
  }))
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
  ])
}
