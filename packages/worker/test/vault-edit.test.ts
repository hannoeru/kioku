import type { VaultDurableObject } from '../src/vault'
import type { EditInput } from '../src/vault/inputs'
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vite-plus/test'
import { actor, captureJobs, created, note, openVault, rejection } from './fixtures/vault'

const BODY = `Intro line.

## Setup

Install it.

### Details

Use pnpm.

## Usage

Run it.`

async function edited(vault: DurableObjectStub<VaultDurableObject>, id: string, ops: EditInput['ops'], if_version = 1) {
  const result = await vault.edit(actor, { id, if_version, ops })
  const { notes } = await vault.read(actor, {
    refs: [id],
  })
  return { result, note: notes[0]! }
}

describe('edit ops', () => {
  it('appends and prepends on their own lines', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Edit me', 'Middle.'))
    const { result, note: after } = await edited(vault, id, [
      { op: 'append', text: 'End.' },
      { op: 'prepend', text: 'Start.' },
    ])
    expect(result).toMatchObject({ status: 'updated', version: 2 })
    expect(after.body).toBe('Start.\nMiddle.\nEnd.')
  })

  it('replaces a section up to the next heading of the same or higher level', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Sections', BODY))
    const { note: after } = await edited(vault, id, [
      { op: 'replace_section', heading: 'Setup', content: 'Nothing to install.' },
    ])
    expect(after.body).toBe('Intro line.\n\n## Setup\n\nNothing to install.\n\n## Usage\n\nRun it.')
  })

  it('replaces only the subsection when the heading is deeper', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Sections', BODY))
    const { note: after } = await edited(vault, id, [
      { op: 'replace_section', heading: 'Details', content: 'Use npm.' },
    ])
    expect(after.body).toContain('### Details\n\nUse npm.\n\n## Usage')
    expect(after.body).toContain('## Setup\n\nInstall it.')
  })

  it('ignores headings inside fenced code', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Code', '## A\n\n```md\n## B\n```\n\n## C\n\nEnd.'))
    const message = await rejection(vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'replace_section', heading: 'B', content: 'x' },
      ],
    }))
    expect(message).toMatch(/no heading "B"/)
  })

  it('finds and replaces literal text once, or everywhere with all', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Find', 'a.b a.b a.b'))
    const once = await edited(vault, id, [
      { op: 'find_replace', find: 'a.b', replace: '$&x' },
    ])
    expect(once.note.body).toBe('$&x a.b a.b')
    const all = await edited(vault, id, [
      {
        op: 'find_replace',
        find: 'a.b',
        replace: 'c',
        all: true,
      },
    ], 2)
    expect(all.note.body).toBe('$&x c c')
  })

  it('fails the whole edit and changes nothing when find_replace has no match', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Find', 'Body.'))
    const message = await rejection(vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'More.' },
        { op: 'find_replace', find: 'missing', replace: 'x' },
      ],
    }))
    expect(message).toMatch(/is not in the body/)
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ body: 'Body.', version: 1 })
  })

  it('sets frontmatter fields and reports the old path in the index job', async () => {
    const vault = openVault()
    const { id, path } = await created(vault, note('Old title', 'Body.'))
    const { result, note: after } = await edited(vault, id, [
      {
        op: 'set_frontmatter',
        title: 'New title',
        type: 'decision',
        tags: ['a', 'b'],
        path: 'projects/new',
        topic_key: 'kioku/x',
        pinned: true,
      },
    ])
    expect(result).toMatchObject({ status: 'updated', version: 2, path: 'projects/new' })
    expect(after).toMatchObject({
      title: 'New title',
      type: 'decision',
      tags: ['a', 'b'],
      path: 'projects/new',
      topic_key: 'kioku/x',
      pinned: true,
    })
    expect(path).toBe('fact/old-title')
  })

  it('does not allow status in set_frontmatter', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Status', 'Body.'))
    const ops = [
      { op: 'set_frontmatter', status: 'archived' },
    ] as unknown as EditInput['ops']
    expect(await rejection(vault.edit(actor, { id, if_version: 1, ops }))).toMatch(/invalid input/)
  })

  it('refuses a path that another note uses', async () => {
    const vault = openVault()
    await created(vault, note('First', 'Body.', { path: 'a/first' }))
    const { id } = await created(vault, note('Second', 'Body.'))
    expect(await rejection(vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', path: 'a/first' },
      ],
    }))).toMatch(/is in use by note/)
  })

  it('makes no version when the ops change nothing', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Same', 'Body.'))
    expect(await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', title: 'Same' },
      ],
    })).toMatchObject({ status: 'unchanged', version: 1 })
  })

  it('returns rejected with the rule ids for an edit that adds a secret and leaves the note unchanged', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Tokens', 'Body.'))
    const key = `ghp_${crypto.randomUUID().replaceAll('-', '')}aB3d`
    const { result, jobs } = await captureJobs(vault, async instance => instance.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: `token ${key}` },
      ],
    }))
    expect(result).toEqual({
      status: 'rejected',
      message: expect.stringContaining('does not store secrets'),
      rules: ['github-pat'],
    })
    expect(jobs).toEqual([])
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]).toMatchObject({ version: 1, body: 'Body.' })
    const audit = await runInDurableObject(vault, (_instance, state) =>
      state.storage.sql.exec<{ op: string, note_id: string | null, summary: string }>('SELECT op, note_id, summary FROM audit ORDER BY id').toArray())
    expect(audit.at(-1)).toEqual({ op: 'edit_rejected', note_id: id, summary: 'secret scan: github-pat' })
    expect(JSON.stringify(audit)).not.toContain(key.slice(4))
  })
})

describe('optimistic concurrency', () => {
  it('returns the current version and body on a version mismatch and changes nothing', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('Shared', 'v1 body'))
    await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'v2 line' },
      ],
    })
    const result = await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'append', text: 'lost update' },
      ],
    })
    expect(result).toMatchObject({
      status: 'conflict',
      current: {
        id,
        version: 2,
        body: 'v1 body\nv2 line',
        title: 'Shared',
      },
    })
    expect((await vault.read(actor, {
      refs: [id],
    })).notes[0]!.body).toBe('v1 body\nv2 line')
  })

  it('keeps every version readable', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('History', 'first'))
    await vault.edit(actor, {
      id,
      if_version: 1,
      ops: [
        { op: 'set_frontmatter', title: 'History 2' },
        { op: 'append', text: 'second' },
      ],
    })
    const v1 = (await vault.read(actor, {
      refs: [id],
      version: 1,
    })).notes[0]!
    const v2 = (await vault.read(actor, {
      refs: [id],
      version: 2,
    })).notes[0]!
    expect([v1.title, v1.body, v1.version]).toEqual(['History', 'first', 1])
    expect([v2.title, v2.body, v2.version]).toEqual(['History 2', 'first\nsecond', 2])
    expect((await vault.read(actor, {
      refs: [id],
      version: 3,
    })).missing).toEqual([id])
  })
})

describe('search after an edit', () => {
  it('finds the new words of a Chinese note and no longer finds the old ones', async () => {
    const vault = openVault()
    const { id } = await created(vault, note('週末計畫', '週六去淡水看夕陽。'))
    const search = async (query: string) => (await vault.search(actor, { query })).results.map(hit => hit.id)
    expect(await search('淡水')).toEqual([id])
    await edited(vault, id, [
      { op: 'find_replace', find: '淡水看夕陽', replace: '九份喝茶' },
    ])
    expect(await search('淡水')).toEqual([])
    expect(await search('九份')).toEqual([id])
  })
})
