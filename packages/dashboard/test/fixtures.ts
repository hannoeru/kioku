import type { Note, NoteSummary, SessionResponse, SyncStatusResponse, VersionSummary } from '../src/api/types'

export const session: SessionResponse = {
  login: 'owner',
  githubId: 1,
  vaults: ['personal'],
  csrfToken: 'csrf-token-1',
}

export const noteId = '01JD0000000000000000000001'
export const otherId = '01JD0000000000000000000002'

export function note(overrides: Partial<Note> = {}): Note {
  return {
    id: noteId,
    title: 'Primary store',
    type: 'decision',
    tags: ['kioku'],
    path: 'decisions/primary-store',
    topic_key: 'kioku/primary-store',
    status: 'active',
    version: 2,
    supersedes: null,
    superseded_by: null,
    pinned: false,
    source: null,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-11-21T09:00:00.000Z',
    extra_frontmatter: {},
    body: 'Durable Objects hold the vault.\n',
    content_hash: 'hash',
    links: { outgoing: [], incoming: [] },
    ...overrides,
  }
}

export function summary(index: number): NoteSummary {
  return {
    id: `01JD00000000000000000001${String(index).padStart(2, '0')}`,
    title: `Note ${index}`,
    type: 'fact',
    path: `facts/note-${index}`,
    status: 'active',
    tags: [],
    pinned: false,
    version: 1,
    created_at: '2026-11-20T10:00:00.000Z',
    updated_at: '2026-11-20T10:00:00.000Z',
  }
}

export const versions: VersionSummary[] = [
  {
    version: 2,
    created_at: '2026-11-21T09:00:00.000Z',
    actor: 'dashboard',
    actor_name: 'Kioku dashboard',
    summary: 'edit v2: find_replace; changed body',
  },
  {
    version: 1,
    created_at: '2026-11-20T10:00:00.000Z',
    actor: 'claude',
    actor_name: 'Claude',
    summary: 'create v1',
  },
]

export const syncedCommit = '0123456789abcdef0123456789abcdef01234567'
export const issueCommit = 'fedcba9876543210fedcba9876543210fedcba98'

export const syncOff: SyncStatusResponse = {
  enabled: false,
  remote: null,
  synced_commit: null,
  last_run_at: null,
  last_error: null,
  pending_outbound: 0,
  issues: [],
}

export function syncOn(overrides: Partial<SyncStatusResponse> = {}): SyncStatusResponse {
  return {
    enabled: true,
    remote: { owner: 'owner', repo: 'kioku-vault-personal', branch: 'main' },
    synced_commit: syncedCommit,
    last_run_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    last_error: null,
    pending_outbound: 0,
    issues: [],
    ...overrides,
  }
}

export const syncIssue = {
  path: 'Meeting notes.md',
  reason: 'too_large',
  message: 'The file is larger than 64 KB.',
  commit: issueCommit,
  at: '2026-11-21T09:00:00.000Z',
} as const satisfies SyncStatusResponse['issues'][number]
