import { runInDurableObject } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/durable-sqlite'
import { describe, expect, it } from 'vitest'
import * as schema from '../src/vault/schema'
import { VaultStore } from '../src/vault/store'
import { contentHash } from '../src/vault/text'
import { patConnection, text, tool } from './fixtures/mcp'
import { actor, captureJobs, created, note, openVault } from './fixtures/vault'

describe('hard delete and supersession', () => {
  it('makes the note that the deleted note superseded active again as a new version, and sends its index job', async () => {
    const vault = openVault()
    const old = await created(vault, note('Primary store is D1', 'D1 holds the notes.', { topic_key: 'kioku/store' }))
    const next = await created(vault, note('Primary store is a DO', 'One DO per vault.', { topic_key: 'kioku/store', supersede_topic: true }))

    const { jobs } = await captureJobs(vault, instance => instance.forget(actor, {
      ids: [next.id],
      mode: 'delete',
      reason: 'wrong',
    }))

    expect((await vault.read(actor, {
      refs: [old.id],
    })).notes[0]).toMatchObject({ status: 'active', superseded_by: null, version: 3 })
    expect(jobs).toEqual([
      {
        noteId: next.id,
        version: 2,
        op: 'delete',
        paths: [next.path],
      },
      {
        noteId: old.id,
        version: 3,
        op: 'upsert',
      },
    ])
    const audit = await vault.audit({ note_id: old.id })
    expect(audit.items.map(item => [item.op, item.summary])).toContainEqual(['supersede_undone', `supersede_undone v3: note ${next.id} was deleted; changed superseded_by,status`])
    expect((await vault.search(actor, { query: 'Primary store' })).results.map(hit => hit.id)).toEqual([old.id])
  })

  it('links the oldest and the newest note when the middle note of a supersession chain is deleted, so only the newest stays current', async () => {
    const vault = openVault()
    const first = await created(vault, note('Store v1', 'D1.', { topic_key: 'kioku/store' }))
    const middle = await created(vault, note('Store v2', 'KV.', { topic_key: 'kioku/store', supersede_topic: true }))
    const last = await created(vault, note('Store v3', 'One DO per vault.', { topic_key: 'kioku/store', supersede_topic: true }))

    await vault.forget(actor, {
      ids: [middle.id],
      mode: 'delete',
      reason: 'wrong step',
    })

    const { notes } = await vault.read(actor, {
      refs: [first.id, last.id],
    })
    expect(notes[0]).toMatchObject({ status: 'superseded', superseded_by: last.id })
    expect(notes[1]).toMatchObject({ status: 'active', supersedes: first.id })
    expect((await vault.search(actor, { query: 'Store' })).results.map(hit => hit.id)).toEqual([last.id])
  })

  it('keeps an archived superseded note archived but lets it be un-archived after the newer note is deleted', async () => {
    const vault = openVault()
    const old = await created(vault, note('Primary store is D1', 'D1 holds the notes.', { topic_key: 'kioku/store' }))
    const next = await created(vault, note('Primary store is a DO', 'One DO per vault.', { topic_key: 'kioku/store', supersede_topic: true }))
    await vault.forget(actor, {
      ids: [old.id],
      mode: 'archive',
      reason: 'old',
    })
    await vault.forget(actor, {
      ids: [next.id],
      mode: 'delete',
      reason: 'wrong',
    })

    expect((await vault.read(actor, {
      refs: [old.id],
    })).notes[0]).toMatchObject({ status: 'archived', superseded_by: null, version: 4 })
    expect(await vault.unarchive(actor, { id: old.id, if_version: 4 })).toMatchObject({ status: 'unarchived', version: 5 })
  })

  it('clears supersedes on the newer note when the older note is deleted', async () => {
    const vault = openVault()
    const old = await created(vault, note('Primary store is D1', 'D1 holds the notes.', { topic_key: 'kioku/store' }))
    const next = await created(vault, note('Primary store is a DO', 'One DO per vault.', { topic_key: 'kioku/store', supersede_topic: true }))
    await vault.forget(actor, {
      ids: [old.id],
      mode: 'delete',
      reason: 'wrong',
    })

    expect((await vault.read(actor, {
      refs: [next.id],
    })).notes[0]).toMatchObject({ status: 'active', supersedes: null, version: 2 })
  })
})

describe('hard delete tombstones', () => {
  it('blocks a re-write of the content of every version, not only the last one', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Home', 'Address: 1 Example Street.'))
    await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'Moved in 2026.' },
      ],
    })
    await vault.edit(actor, {
      id,
      if_version: 2,
      ops: [
        { op: 'set_frontmatter', title: 'Home address' },
      ],
    })
    await vault.forget(actor, {
      ids: [id],
      mode: 'delete',
      reason: 'private',
    })

    for (const [title, body] of [
      ['Home', 'Address: 1 Example Street.'],
      ['Home', 'Address: 1 Example Street.\nMoved in 2026.'],
      ['Home address', 'Address: 1 Example Street.\nMoved in 2026.'],
    ])
      expect(await vault.write(actor, note(title!, body!)), `${title}: ${body}`).toMatchObject({ status: 'tombstoned', reason: 'private' })
  })

  it('refuses an edit that gives another note the deleted title and body, and writes nothing', async () => {
    const vault = openVault()
    const deleted = await created(vault, note('Old salary note', 'The salary is 100.'))
    await vault.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'private',
    })
    const other = await created(vault, note('Temp', 'tmp'))
    const connection = await patConnection(['memory:read', 'memory:write'])

    const edited = await tool(connection, 'memory_edit', {
      id: other.id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', title: 'Old salary note' },
        { op: 'find_replace', find: 'tmp', replace: 'The salary is 100.' },
      ],
    })

    expect(edited.structuredContent).toMatchObject({
      status: 'tombstoned',
      id: other.id,
      deleted_at: expect.any(String),
    })
    expect(text(edited)).toContain('Nothing was written: the user deleted this content on')
    expect(text(edited)).toContain('(reason: private)')
    expect((await vault.read(actor, {
      refs: [other.id],
    })).notes[0]).toMatchObject({ version: 1, title: 'Temp', body: 'tmp' })
  })

  it('refuses a restore of an old version whose content was deleted with another note', async () => {
    const vault = openVault()
    const deleted = await created(vault, note('Old salary note', 'The salary is 100.'))
    const copy = await created(vault, note('Old salary note', 'The salary is 100.', { on_duplicate: 'create' }))
    await vault.edit(actor, {
      id: copy.id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', title: 'Salary' },
        { op: 'find_replace', find: '100', replace: 'private' },
      ],
    })
    await vault.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'private',
    })

    const restored = await vault.restore(actor, { id: copy.id, version: 1, if_version: 2 })

    expect(restored).toMatchObject({ status: 'tombstoned', reason: 'private' })
    expect((await vault.read(actor, {
      refs: [copy.id],
    })).notes[0]).toMatchObject({ version: 2, title: 'Salary', body: 'The salary is private.' })
  })

  it('still edits the other fields of a note whose content matches a tombstone', async () => {
    const vault = openVault()
    const deleted = await created(vault, note('Shared text', 'Same body.'))
    const copy = await created(vault, note('Shared text', 'Same body.', { on_duplicate: 'create' }))
    await vault.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'private',
    })

    const edited = await vault.edit(actor, {
      id: copy.id,
      if_version: 1,
      ops: [
        {
          op: 'set_frontmatter',
          tags: ['kept'],
        },
      ],
    })

    expect(edited, 'the edit does not bring deleted content back, because the note already holds it').toMatchObject({ status: 'updated', version: 2 })
  })
  it('refuses deleted content in the store itself, so a write path that skips the tombstone check writes nothing', async () => {
    const vault = openVault()
    const deleted = await created(vault, note('Old salary note', 'The salary is 100.'))
    await vault.forget(actor, {
      ids: [deleted.id],
      mode: 'delete',
      reason: 'private',
    })
    const other = await created(vault, note('Temp', 'tmp'))
    const hash = await contentHash('Old salary note', 'The salary is 100.')
    const refusal = 'the owner deleted this content on'

    await runInDurableObject(vault, (_instance, state) => {
      const store = new VaultStore(drizzle(state.storage, { schema }), state.storage.sql)
      const current = store.byId(other.id)!
      expect(() => store.update(current, { title: 'Old salary note', body: 'The salary is 100.', contentHash: hash }, actor, 'edit', 'probe')).toThrow(refusal)
      expect(() => store.create({
        title: 'Old salary note',
        body: 'The salary is 100.',
        type: 'note',
        tags: [],
        pinned: false,
        source: {},
        extra_frontmatter: {},
        contentHash: hash,
      }, actor, [])).toThrow(refusal)
      expect(() => store.insertImported({
        ...current,
        id: deleted.id,
        path: 'note/old-salary-note',
        title: 'Old salary note',
        body: 'The salary is 100.',
        content_hash: hash,
      }, actor)).toThrow(refusal)
    })

    expect((await vault.read(actor, {
      refs: [other.id, deleted.id],
    })).notes).toMatchObject([
      {
        id: other.id,
        version: 1,
        title: 'Temp',
        body: 'tmp',
      },
    ])
  })
})
