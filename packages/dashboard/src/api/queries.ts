import type { QueryClient } from '@tanstack/vue-query'
import type { Api } from './client'
import type { SessionResponse } from './types'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { useApi } from './client'

export const keys = {
  session: ['session'] as const,
  notes: ['notes'] as const,
  folders: ['folders'] as const,
  search: ['search'] as const,
  graph: ['graph'] as const,
  note: (id: string) => ['note', id] as const,
  audit: ['audit'] as const,
  status: ['status'] as const,
  drift: ['drift'] as const,
  health: ['health'] as const,
  tokens: ['tokens'] as const,
  clients: ['clients'] as const,
  snapshots: ['snapshots'] as const,
  backups: ['backups'] as const,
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

export function useBackups() {
  const api = useApi()
  return useQuery({
    queryKey: keys.backups,
    queryFn: () => api.backups(),
  })
}

export function useNoteChanged() {
  const queryClient = useQueryClient()
  return (id: string) => Promise.all([
    queryClient.invalidateQueries({
      queryKey: keys.note(id),
    }),
    queryClient.invalidateQueries({
      queryKey: keys.notes,
    }),
    queryClient.invalidateQueries({
      queryKey: keys.folders,
    }),
    queryClient.invalidateQueries({
      queryKey: keys.search,
    }),
    queryClient.invalidateQueries({
      queryKey: keys.audit,
    }),
    queryClient.invalidateQueries({
      queryKey: keys.graph,
    }),
  ])
}
