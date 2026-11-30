import type { Note, NoteSummary, SessionResponse, VersionSummary } from '../src/api/types'

export const session: SessionResponse = {
  login: 'owner',
  githubId: 1,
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
    read_only: null,
    links: { outgoing: [], incoming: [] },
    lang: null,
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
    lang: null,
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
