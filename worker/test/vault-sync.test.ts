import type { SyncedFileInput } from '../src/sync/model'
import type { Actor } from '../src/vault/model'
import { describe, expect, it } from 'vitest'
import { parseNoteFile, renderNote } from '../src/markdown/note'
import { parseSyncedFile } from '../src/sync/engine'
import { notePathSchema } from '../src/vault/model'
import { syncedVault } from './fixtures/sync'
import { actor as agent, captureJobs, created, note, openVault } from './fixtures/vault'

const gitSync: Actor = { clientId: 'git-sync', clientName: 'Git sync', githubId: 1001 }
const secret = `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`

function file(path: string, body: string, extra: Partial<SyncedFileInput> = {}): SyncedFileInput {
  return {
    id: null,
    base_version: null,
    tracked: false,
    path,
    fields: {
      title: path.split('/').at(-1)!,
      type: 'note',
      tags: [],
      topic_key: null,
      pinned: false,
    },
    extra_frontmatter: {},
    body,
    ...extra,
  }
}

describe('note paths', () => {
  it('allows spaces inside a folder or file name, also the ideographic space', () => {
    for (const path of [
      'Meeting notes',
      'inbox/Meeting notes 2026',
      '日記/会議 メモ',
      '日記/会議　メモ',
    ])
      expect(notePathSchema.safeParse(path).success, path).toBe(true)
  })

  it('refuses \\ : * ? " < > |, a space at the start or end of a segment, and other whitespace', () => {
    for (const path of [
      'a\\b',
      'a:b',
      'a*b',
      'a?b',
      'a"b',
      'a<b',
      'a>b',
      'a|b',
      ' a',
      'a ',
      'a /b',
      'a/ b',
      'a\tb',
      'a\nb',
      'a\u00A0b',
      'a//b',
      './a',
      'a/..',
    ])
      expect(notePathSchema.safeParse(path).success, JSON.stringify(path)).toBe(false)
  })
})

describe('applySyncedFile', () => {
  it('creates a note at the file path with a sync audit row, a Git source and the normal index job', async () => {
    const vault = openVault()
    const { result, jobs } = await captureJobs(vault, instance => instance.applySyncedFile(gitSync, file('inbox/Meeting notes', 'Agenda.', {
      extra_frontmatter: {
        aliases: ['standup'],
      },
    })))
    expect(result).toMatchObject({ status: 'created', version: 1 })
    const id = (result as { id: string }).id
    const { notes } = await vault.read(agent, {
      refs: ['inbox/Meeting notes'],
      include_links: false,
    })
    expect(notes[0]).toMatchObject({
      id,
      title: 'Meeting notes',
      path: 'inbox/Meeting notes',
      source: { sync: 'git', file: 'inbox/Meeting notes.md' },
      extra_frontmatter: {
        aliases: ['standup'],
      },
    })
    expect(jobs).toEqual([
      expect.objectContaining({ noteId: id, version: 1, op: 'upsert' }),
    ])
    const { items } = await vault.audit({ note_id: id })
    expect(items[0]).toMatchObject({
      op: 'sync',
      actor_client: 'git-sync',
      actor_name: 'Git sync',
      summary: 'sync v1 type=note',
    })
  })

  it('updates the whole note when the base version is current, including extra frontmatter, with audit "sync vN"', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Primary store', 'Durable Objects.', {
      type: 'decision',
      topic_key: 'kioku/store',
      tags: ['kioku'],
    }))
    const { result, jobs } = await captureJobs(vault, instance => instance.applySyncedFile(gitSync, file('decision/primary-store', 'Durable Objects, one per vault.', {
      id,
      base_version: 1,
      fields: {
        title: 'Primary store',
        type: 'decision',
        tags: ['kioku', 'storage'],
        topic_key: 'kioku/store',
        pinned: true,
      },
      extra_frontmatter: {
        aliases: ['store'],
      },
    })))
    expect(result).toEqual({ status: 'updated', id, version: 2 })
    expect(jobs).toEqual([
      expect.objectContaining({ noteId: id, version: 2, op: 'upsert' }),
    ])
    const current = (await vault.read(agent, {
      refs: [id],
      include_links: false,
    })).notes[0]!
    expect(current).toMatchObject({
      body: 'Durable Objects, one per vault.',
      tags: ['kioku', 'storage'],
      pinned: true,
      extra_frontmatter: {
        aliases: ['store'],
      },
      version: 2,
    })
    const { items } = await vault.audit({ note_id: id })
    expect(items[0]).toMatchObject({ op: 'sync', summary: 'sync v2: changed tags,pinned,body,extra_frontmatter' })
  })

  it('moves the note when the file moved and the version is current', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('Primary store', 'Body.'))
    const current = (await vault.read(agent, {
      refs: [id],
      include_links: false,
    })).notes[0]!
    const { result, jobs } = await captureJobs(vault, instance => instance.applySyncedFile(gitSync, file('archive/Primary store', 'Body.', {
      id,
      base_version: 1,
      fields: {
        title: current.title,
        type: current.type,
        tags: current.tags,
        topic_key: null,
        pinned: false,
      },
    })))
    expect(result).toEqual({ status: 'updated', id, version: 2 })
    expect(jobs[0]).toMatchObject({ previousPath: path })
  })

  it('answers unchanged and writes no version when the file holds what the note holds', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('Same', 'Body.'))
    expect(await vault.applySyncedFile(gitSync, file(path, 'Body.', {
      id,
      base_version: 1,
      fields: {
        title: 'Same',
        type: 'fact',
        tags: [],
        topic_key: null,
        pinned: false,
      },
    }))).toEqual({ status: 'unchanged', id, version: 1 })
  })

  it('answers conflict and changes nothing when the note changed in Kioku after the base version', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('Moving', 'v1.'))
    await vault.edit(agent, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'agent line' },
      ],
    })
    expect(await vault.applySyncedFile(gitSync, file(path, 'from Obsidian', { id, base_version: 1 }))).toEqual({ status: 'conflict', id, current_version: 2 })
    expect((await vault.read(agent, {
      refs: [id],
      include_links: false,
    })).notes[0]!.body).toContain('agent line')
  })

  it('answers conflict for a new file at a path that another note holds', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('Held', 'Body.'))
    expect(await vault.applySyncedFile(gitSync, file(path, 'other'))).toEqual({ status: 'conflict', id, current_version: 1 })
  })

  it('answers invalid when a tracked note would move onto the path of another note', async () => {
    const vault = openVault()
    const first = await created(vault, note('First', 'Body.'))
    const second = await created(vault, note('Second', 'Body.'))
    expect(await vault.applySyncedFile(gitSync, file(second.path, 'Body.', { id: first.id, base_version: 1 }))).toEqual({
      status: 'invalid',
      message: `path ${second.path} is in use by note ${second.id}`,
    })
  })

  it('rejects a file with a secret, records sync_rejected and does not write over the note', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('Keys', 'No keys here.'))
    const result = await vault.applySyncedFile(gitSync, file(path, `token ${secret}`, { id, base_version: 1 }))
    expect(result).toMatchObject({
      status: 'rejected',
      rules: ['github-pat'],
    })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect((await vault.read(agent, {
      refs: [id],
      include_links: false,
    })).notes[0]).toMatchObject({ body: 'No keys here.', version: 1 })
    expect((await vault.audit({ note_id: id })).items[0]).toMatchObject({ op: 'sync_rejected', summary: 'secret scan: github-pat' })
    expect(await vault.applySyncedFile(gitSync, file('inbox/new', 'body', {
      extra_frontmatter: { api_key: secret },
    }))).toMatchObject({ status: 'rejected' })
  })

  it('answers tombstoned for a new file with the content of a hard-deleted note', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Gone', 'Deleted body.'))
    await vault.forget(agent, {
      ids: [id],
      mode: 'delete',
      reason: 'test',
    })
    expect(await vault.applySyncedFile(gitSync, file('inbox/Gone', 'Deleted body.', {
      fields: {
        title: 'Gone',
        type: 'note',
        tags: [],
        topic_key: null,
        pinned: false,
      },
    }))).toMatchObject({ status: 'tombstoned' })
  })

  it('round-trips a Japanese path with spaces: file, note, mirror file, file', async () => {
    const vault = openVault()
    const text = '---\ntags: [日記]\n---\n今日の会議。\n'
    const input = parseSyncedFile({
      kind: 'apply',
      path: '日記/会議 メモ 2026.md',
      blob_sha: '0'.repeat(40),
      note_id: null,
      base_version: null,
    }, new TextEncoder().encode(text))
    expect(input.kind).toBe('input')
    const result = await vault.applySyncedFile(gitSync, (input as { input: SyncedFileInput }).input)
    expect(result.status).toBe('created')
    const stored = (await vault.read(agent, {
      refs: ['日記/会議 メモ 2026'],
      include_links: false,
    })).notes[0]!
    expect(stored).toMatchObject({
      path: '日記/会議 メモ 2026',
      title: '会議 メモ 2026',
      tags: ['日記'],
      body: '今日の会議。\n',
    })
    const { content_hash: _hash, links: _links, ...mirror } = stored
    const rendered = renderNote(mirror)
    expect(parseNoteFile(rendered)).toEqual(mirror)
    const again = parseSyncedFile({
      kind: 'apply',
      path: '日記/会議 メモ 2026.md',
      blob_sha: '1'.repeat(40),
      note_id: stored.id,
      base_version: stored.version,
    }, new TextEncoder().encode(rendered))
    expect(await vault.applySyncedFile(gitSync, (again as { input: SyncedFileInput }).input)).toEqual({ status: 'unchanged', id: stored.id, version: 1 })
  })
})

describe('forget with Git sync', () => {
  it('names the Git history of the sync remote as a copy Kioku cannot remove, only while sync is on', async () => {
    const plain = openVault()
    const { id: plainId } = await created(plain, note('Plain', 'Body.'))
    expect((await plain.forget(agent, {
      ids: [plainId],
      mode: 'delete',
      reason: 'test',
    })).residual_copies).not.toHaveProperty('git_history')

    const synced = await syncedVault()
    const { id } = await created(synced.notes, note('Synced', 'Body.'))
    const forgotten = await synced.notes.forget(agent, {
      ids: [id],
      mode: 'delete',
      reason: 'test',
    })
    expect(forgotten.residual_copies.git_history).toBe(`owner/${synced.repo}@main`)
  })
})
