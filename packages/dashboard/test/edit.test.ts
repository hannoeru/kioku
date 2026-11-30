import { describe, expect, it } from 'vite-plus/test'
import { changedFields, editOps, noteFields, rebaseDraft } from '../src/lib/edit'
import { note } from './fixtures'

describe('editOps', () => {
  const base = noteFields(note())

  it('sends nothing when the draft equals the note', () => {
    expect(editOps(base, {
      ...base,
      tags: [...base.tags],
    })).toEqual([])
  })

  it('replaces the whole body in one find_replace guarded by the old body', () => {
    expect(editOps(base, { ...base, body: '書き直した本文\n' })).toEqual([
      { op: 'find_replace', find: 'Durable Objects hold the vault.\n', replace: '書き直した本文\n' },
    ])
  })

  it('appends when the note had no body, because find_replace needs text to find', () => {
    expect(editOps({ ...base, body: '' }, { ...base, body: 'New text' })).toEqual([
      { op: 'append', text: 'New text' },
    ])
  })

  it('puts only the changed frontmatter fields in one set_frontmatter op', () => {
    expect(editOps(base, {
      ...base,
      title: 'Primary store (v2)',
      tags: ['kioku', 'storage'],
      topic_key: null,
      pinned: true,
    })).toEqual([
      {
        op: 'set_frontmatter',
        title: 'Primary store (v2)',
        tags: ['kioku', 'storage'],
        topic_key: null,
        pinned: true,
      },
    ])
  })
})

describe('rebaseDraft', () => {
  const original = noteFields(note())
  const current = {
    ...original,
    title: 'Primary store (agent)',
    tags: ['kioku', 'agent'],
    body: 'Agent text.\n',
  }

  it('keeps the fields that only the newer version changed and puts the owner\'s changes on top', () => {
    const draft = { ...original, body: 'My text.\n', pinned: true }
    expect(rebaseDraft(original, draft, current)).toEqual({ ...current, body: 'My text.\n', pinned: true })
  })

  it('makes the save after a conflict send only the owner\'s changes', () => {
    const draft = { ...original, body: 'My text.\n' }
    expect(editOps(current, rebaseDraft(original, draft, current))).toEqual([
      { op: 'find_replace', find: 'Agent text.\n', replace: 'My text.\n' },
    ])
  })

  it('names each changed field', () => {
    expect(changedFields(original, current)).toEqual(['title', 'tags', 'body'])
  })
})
