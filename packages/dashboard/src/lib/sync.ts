import type { SyncIssueReason, SyncStatusResponse } from '../api/types'

export type SyncState = 'off' | 'ok' | 'error'

export const SYNC_GUIDE_URL = 'https://github.com/hannoeru/kioku/blob/main/docs/sync.md'

export function syncState(status: SyncStatusResponse): SyncState {
  if (!status.enabled)
    return 'off'
  return status.last_error === null
    ? 'ok'
    : 'error'
}

export const syncStateDisplay = {
  ok: {
    icon: 'i-pixelarticons-cloud-done',
    color: 'success',
    label: 'Git sync is up to date',
  },
  error: {
    icon: 'i-pixelarticons-alert',
    color: 'error',
    label: 'Git sync failed on the last run',
  },
} as const satisfies Record<Exclude<SyncState, 'off'>, { icon: string, color: string, label: string }>

export const issueReasonColor = {
  invalid: 'error',
  too_large: 'error',
  rejected: 'error',
  tombstoned: 'neutral',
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
