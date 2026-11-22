import type { SyncIssueReason, SyncStatusResponse } from '../api/types'

export type SyncState = 'off' | 'ok' | 'pending' | 'error'

export const SYNC_GUIDE_URL = 'https://github.com/hannoeru/kioku/blob/main/docs/sync.md'

export function syncState(status: SyncStatusResponse): SyncState {
  if (!status.enabled)
    return 'off'
  if (status.last_error !== null)
    return 'error'
  return status.pending_outbound > 0
    ? 'pending'
    : 'ok'
}

export function pendingLabel(count: number): string {
  return count === 1
    ? '1 note waits for the next commit'
    : `${count} notes wait for the next commit`
}

export const syncStateDisplay = {
  ok: {
    icon: 'i-pixelarticons-cloud-done',
    color: 'success',
    label: () => 'Git sync is up to date',
  },
  pending: {
    icon: 'i-pixelarticons-cloud-upload',
    color: 'info',
    label: (status: SyncStatusResponse) => `Git sync: ${pendingLabel(status.pending_outbound)}`,
  },
  error: {
    icon: 'i-pixelarticons-alert',
    color: 'error',
    label: () => 'Git sync failed on the last run',
  },
} as const satisfies Record<Exclude<SyncState, 'off'>, { icon: string, color: string, label: (status: SyncStatusResponse) => string }>

export const issueReasonColor = {
  invalid: 'error',
  too_large: 'error',
  rejected: 'error',
  conflict: 'warning',
  tombstoned: 'neutral',
  unsupported: 'neutral',
} as const satisfies Record<SyncIssueReason, string>

interface Repository {
  owner: string
  repo: string
}

export function repositoryUrl({ owner, repo }: Repository): string {
  return `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

export function branchUrl(remote: Repository & { branch: string }): string {
  return `${repositoryUrl(remote)}/tree/${remote.branch.split('/').map(encodeURIComponent).join('/')}`
}

export function commitUrl(remote: Repository, sha: string): string {
  return `${repositoryUrl(remote)}/commit/${encodeURIComponent(sha)}`
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7)
}
