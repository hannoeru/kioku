import type { BackupsResponse, CreateSnapshotResponse, SnapshotsResponse } from '../src/api/v1/contract'
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'
import { snapshotKey } from '../src/ops/snapshot'
import { testEnv } from './fixtures/mcp'
import { nightlyTick } from './fixtures/nightly'
import { api, dashboard } from './fixtures/session'
import { created, note, openVault } from './fixtures/vault'
import { readZip } from './fixtures/zip'

const DAY_MS = 86_400_000

function nightly(after?: number): Promise<void> {
  return nightlyTick(testEnv, after)
}

async function names(): Promise<string[]> {
  const response = await api(await dashboard(), '/snapshots')
  return (await response.json<SnapshotsResponse>()).snapshots.map(snapshot => snapshot.name)
}

describe('snapshots API', () => {
  it('takes a snapshot now without replacing the nightly snapshot of the same day', async () => {
    await created(openVault(), note('Snapshot me', 'Body.'))
    await openVault().updateBackupSettings({ backup_time: '00:00', time_zone: 'UTC' })
    const day = new Date().toISOString().slice(0, 10)
    await nightly(Date.parse(day))
    const session = await dashboard()

    const response = await api(session, '/snapshots', { method: 'POST' })

    expect(response.status).toBe(201)
    const { snapshot } = await response.json<CreateSnapshotResponse>()
    expect(snapshot).toEqual({
      name: expect.stringMatching(new RegExp(`^${day}T\\d{6}Z\\.zip$`)),
      key: `snapshots/${snapshot.name}`,
      kind: 'manual',
      created_at: expect.any(String),
      size: expect.any(Number),
    })
    expect((await env.MIRROR.head(snapshot.key))?.size).toBe(snapshot.size)
    const listed = await (await api(session, '/snapshots')).json<SnapshotsResponse>()
    expect(listed.snapshots, 'newest first').toEqual([
      snapshot,
      {
        name: `${day}.zip`,
        key: snapshotKey(day),
        kind: 'nightly',
        created_at: expect.any(String),
        size: expect.any(Number),
      },
    ])
  })

  it('lists only the files that Kioku writes under snapshots/', async () => {
    await env.MIRROR.put('snapshots/2026-11-20.zip', 'zip')
    await env.MIRROR.put('snapshots/notes.txt', 'mine')
    await env.MIRROR.put('snapshots/2026-02-30.zip', 'not a date')
    await env.MIRROR.put('notes/2026-11-21.zip', 'not a snapshot')

    expect(await names()).toEqual(['2026-11-20.zip'])
  })

  it('downloads a snapshot as a zip attachment', async () => {
    const { id } = await created(openVault(), note('Downloaded', 'Body.'))
    await nightly(Date.parse('2026-11-21T18:00:00Z'))

    const response = await api(await dashboard(), '/snapshots/2026-11-22.zip')

    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/zip')
    expect(response.headers.get('Content-Disposition')).toBe('attachment; filename="kioku-snapshot-2026-11-22.zip"')
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    const entries = readZip(new Uint8Array(await response.arrayBuffer()))
    const path = (await openVault().exportNote(id))!.path
    expect(entries.map(entry => entry.name)).toContain(`notes/${path}.md`)
    expect(entries.map(entry => entry.name)).toContain('manifest.json')
  })

  it('refuses a name that is not a snapshot name, and answers 404 for one that does not exist', async () => {
    const session = await dashboard()
    await env.MIRROR.put('snapshots/notes.txt', 'mine')
    for (const name of [
      'notes.txt',
      '2026-02-30.zip',
      '2026-11-21.zip.bak',
      '2026-11-21T1015Z.zip',
      '..%2Fnotes%2Fa.zip',
    ]) {
      const response = await api(session, `/snapshots/${name}`)
      expect(response.status, name).toBe(400)
      expect((await response.json<{ error: string }>()).error).toBe('invalid_request')
    }
    const missing = await api(session, '/snapshots/2026-11-21.zip')
    expect(missing.status).toBe(404)
  })

  it('needs the CSRF header to take a snapshot', async () => {
    const response = await api(await dashboard(), '/snapshots', {
      method: 'POST',
      headers: { 'X-Kioku-CSRF': 'wrong' },
    })

    expect(response.status).toBe(403)
    expect(await names()).toEqual([])
  })
})

describe('backup settings', () => {
  it('keeps snapshots for 30 days and has no GitHub backup by default', async () => {
    const response = await api(await dashboard(), '/backups')

    expect(await response.json()).toEqual({
      settings: {
        snapshot_retention_days: 30,
        github: null,
        backup_time: '03:00',
        time_zone: 'Asia/Tokyo',
      },
      nightly: {
        next_run_at: expect.any(String),
      },
      github: {
        set_up: false,
        running_since: null,
        last_run: null,
        last_commit: null,
      },
    } satisfies BackupsResponse)
  })

  it('saves the retention and the GitHub repository', async () => {
    const session = await dashboard()

    const saved = await api(session, '/backups', {
      method: 'PATCH',
      body: {
        snapshot_retention_days: 90,
        github: { repository: 'octocat/kioku-backup', branch: 'backups/kioku' },
      },
    })
    expect(saved.status).toBe(200)
    expect((await saved.json<BackupsResponse>()).settings).toEqual({
      snapshot_retention_days: 90,
      github: { repository: 'octocat/kioku-backup', branch: 'backups/kioku' },
      backup_time: '03:00',
      time_zone: 'Asia/Tokyo',
    })

    await api(session, '/backups', {
      method: 'PATCH',
      body: { snapshot_retention_days: null },
    })
    expect((await (await api(session, '/backups')).json<BackupsResponse>()).settings, 'a change of one setting keeps the other').toEqual({
      snapshot_retention_days: null,
      github: { repository: 'octocat/kioku-backup', branch: 'backups/kioku' },
      backup_time: '03:00',
      time_zone: 'Asia/Tokyo',
    })

    await api(session, '/backups', {
      method: 'PATCH',
      body: { github: null },
    })
    expect((await (await api(session, '/backups')).json<BackupsResponse>()).settings.github).toBeNull()
  })

  it('refuses a retention that is not offered, a bad repository, a bad branch and unknown fields', async () => {
    const session = await dashboard()
    for (const body of [
      { snapshot_retention_days: 45 },
      { snapshot_retention_days: 0 },
      {
        github: { repository: 'not a repository', branch: 'main' },
      },
      {
        github: { repository: 'octocat/../etc', branch: 'main' },
      },
      {
        github: { repository: 'octocat/kioku', branch: '../main' },
      },
      {
        github: { repository: 'octocat/kioku', branch: 'main.lock' },
      },
      {
        github: { repository: 'octocat/kioku', branch: 'a b' },
      },
      {
        github: { repository: 'octocat/kioku' },
      },
      { retention: 30 },
    ]) {
      const response = await api(session, '/backups', { method: 'PATCH', body })
      expect(response.status, JSON.stringify(body)).toBe(400)
    }
    expect((await (await api(session, '/backups')).json<BackupsResponse>()).settings).toEqual({
      snapshot_retention_days: 30,
      github: null,
      backup_time: '03:00',
      time_zone: 'Asia/Tokyo',
    })
  })
})

describe('snapshot retention', () => {
  async function olderSnapshots(): Promise<void> {
    await env.MIRROR.put('snapshots/2026-11-01.zip', 'nightly')
    await env.MIRROR.put('snapshots/2026-11-01T101500Z.zip', 'manual')
    await env.MIRROR.put('snapshots/notes.txt', 'not a snapshot')
  }

  it('deletes the snapshots older than the retention on the nightly run', async () => {
    await olderSnapshots()
    await openVault().updateBackupSettings({ snapshot_retention_days: 7 })
    await nightly(Date.now() + 8 * DAY_MS)

    expect(await names()).not.toContain('2026-11-01.zip')
    expect(await names()).not.toContain('2026-11-01T101500Z.zip')
    expect(await env.MIRROR.head('snapshots/notes.txt'), 'a file that is not a snapshot stays').not.toBeNull()
  })

  it('keeps the snapshots that are younger than the retention', async () => {
    await olderSnapshots()
    await nightly(Date.now() + 8 * DAY_MS)

    expect(await names()).toHaveLength(3)
  })

  it('keeps every snapshot when the retention is forever', async () => {
    await olderSnapshots()
    await openVault().updateBackupSettings({ snapshot_retention_days: null })

    await nightly(Date.now() + 400 * DAY_MS)

    expect(await names()).toHaveLength(3)
  })
})
