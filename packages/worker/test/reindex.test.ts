import { describe, expect, it } from 'vite-plus/test'
import { call, origin, patConnection } from './fixtures/mcp'
import { created, holdJobs, note, openVault } from './fixtures/vault'

function reindex(token: string | undefined): Promise<Response> {
  return call(`${origin}/api/reindex`, {
    method: 'POST',
    headers: token === undefined
      ? {}
      : { Authorization: `Bearer ${token}` },
  })
}

describe('reindex endpoint', () => {
  it('enqueues one upsert job for every note of the vault, with any status, across pages', async () => {
    const stub = openVault()
    const jobs = await holdJobs(stub)
    const ids: string[] = []
    for (let i = 0; i < 205; i++)
      ids.push((await created(stub, note(`Note number ${i}`, `Body ${i}.`, { on_duplicate: 'create' }))).id)
    jobs.splice(0)
    const { token } = await patConnection(['memory:admin'])

    const response = await reindex(token)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ enqueued: 205 })
    expect(jobs.map(job => job.noteId).sort()).toEqual(ids.sort())
    expect(jobs.every(job => job.op === 'upsert' && job.version === 1)).toBe(true)
  }, 60_000)

  it('refuses a token without memory:admin and a missing token', async () => {
    const writer = await patConnection(['memory:write'])

    expect((await reindex(writer.token)).status).toBe(403)
    expect((await reindex(undefined)).status).toBe(401)
  })
})
