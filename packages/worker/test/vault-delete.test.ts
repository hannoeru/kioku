import { describe, expect, it } from 'vitest'
import { actor, captureJobs, created, note, openVault, testVaultName } from './fixtures/vault'

describe('hard delete and supersession', () => {
  it('makes the note that the deleted note superseded active again as a new version, and sends its index job', async () => {
    const name = testVaultName()
    const vault = openVault(name)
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
        vault: name,
        noteId: next.id,
        version: 2,
        op: 'delete',
        paths: [next.path],
      },
      {
        vault: name,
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
})
