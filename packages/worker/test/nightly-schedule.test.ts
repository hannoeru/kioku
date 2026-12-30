import type { BackupsResponse } from '../src/api/v1/contract'
import { createScheduledController } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import config from '../cloudflare.config.ts?raw'
import worker from '../src/index'
import { firstRunFrom, localTime, nextRun, TICK_MS } from '../src/ops/schedule'
import { testEnv } from './fixtures/mcp'
import { api, dashboard } from './fixtures/session'
import { openVault } from './fixtures/vault'

afterEach(() => {
  vi.restoreAllMocks()
})

function tick(iso: string): Promise<void> {
  return worker.scheduled(createScheduledController({
    scheduledTime: new Date(iso),
    cron: '*/15 * * * *',
  }), testEnv)
}

async function nightlySnapshots(): Promise<string[]> {
  const listed = await env.MIRROR.list({ prefix: 'snapshots/' })
  return listed.objects.map(object => object.key)
}

function countUploads() {
  return vi.spyOn(testEnv.MIRROR, 'createMultipartUpload')
}

async function claims(from: string, to: string): Promise<[string, string][]> {
  const stub = openVault()
  const claimed: [string, string][] = []
  for (let at = Date.parse(from); at <= Date.parse(to); at += TICK_MS) {
    const date = await stub.claimNightly(at)
    if (date !== null) {
      claimed.push([
        new Date(at).toISOString(),
        date,
      ])
    }
  }
  return claimed
}

describe('nightly schedule', () => {
  it('runs every 15 minutes in the cron config, the step of the backup time', () => {
    const schedules = [
      ...config.matchAll(/triggers\.scheduled\(\{ schedule: '([^']+)' \}\)/g),
    ].map(match => match[1])
    expect(schedules).toEqual(['*/15 * * * *'])
    expect(TICK_MS).toBe(15 * 60_000)
  })

  it('runs at 03:00 in Asia/Tokyo by default, at the first tick at or after the backup time, once for each local date', async () => {
    const uploads = countUploads()

    await tick('2026-11-21T17:45:00Z')
    expect(await nightlySnapshots(), '02:45 in Tokyo is before the backup time').toEqual([])

    await tick('2026-11-21T18:00:00Z')
    await tick('2026-11-21T18:15:00Z')
    await tick('2026-11-22T14:45:00Z')
    expect(await nightlySnapshots(), 'the snapshot has the local date').toEqual(['snapshots/2026-11-22.zip'])
    expect(uploads).toHaveBeenCalledTimes(1)

    await tick('2026-11-22T18:00:00Z')
    expect(await nightlySnapshots()).toEqual(['snapshots/2026-11-22.zip', 'snapshots/2026-11-23.zip'])
    expect(uploads).toHaveBeenCalledTimes(2)
  })

  it('claims a local date once when ticks come at the same time', async () => {
    const uploads = countUploads()
    const stub = openVault()
    const at = Date.parse('2026-11-21T18:00:00Z')

    const claimed = await Promise.all(Array.from({ length: 5 }, () => stub.claimNightly(at)))
    await Promise.all(Array.from({ length: 3 }, () => tick('2026-11-22T18:00:00Z')))

    expect(claimed.filter(date => date !== null)).toEqual(['2026-11-22'])
    expect(uploads).toHaveBeenCalledTimes(1)
    expect(await nightlySnapshots()).toEqual(['snapshots/2026-11-23.zip'])
  })

  it('runs at the next tick when the backup time moves to a time that passed today with no run, and not again on a date that ran', async () => {
    const uploads = countUploads()
    const session = await dashboard()
    await api(session, '/backups', {
      method: 'PATCH',
      body: { backup_time: '05:00' },
    })
    await tick('2026-11-21T19:00:00Z')
    expect(uploads, '04:00 in Tokyo is before 05:00').not.toHaveBeenCalled()

    await api(session, '/backups', {
      method: 'PATCH',
      body: { backup_time: '02:00' },
    })
    await tick('2026-11-21T19:15:00Z')
    expect(uploads, '04:15 is after the new time 02:00').toHaveBeenCalledTimes(1)

    await api(session, '/backups', {
      method: 'PATCH',
      body: { backup_time: '06:00' },
    })
    await tick('2026-11-21T21:00:00Z')
    expect(uploads, 'the date ran already').toHaveBeenCalledTimes(1)
    await tick('2026-11-22T21:00:00Z')
    expect(uploads).toHaveBeenCalledTimes(2)
  })

  it('keeps the claim of a failed run, so it does not repeat on that date, and runs again the next local date', async () => {
    const uploads = countUploads().mockRejectedValueOnce(new Error('R2 is down'))
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(tick('2026-11-21T18:00:00Z')).rejects.toThrow('nightly step(s) failed')
    await tick('2026-11-21T18:15:00Z')
    expect(uploads).toHaveBeenCalledTimes(1)

    await tick('2026-11-22T18:00:00Z')
    expect(uploads).toHaveBeenCalledTimes(2)
    expect(await nightlySnapshots()).toEqual(['snapshots/2026-11-23.zip'])
  })

  it('runs once on the day when Europe/Berlin skips the backup time (02:30 on 29 March 2026), at 03:00', async () => {
    await openVault().updateBackupSettings({ backup_time: '02:30', time_zone: 'Europe/Berlin' })

    expect(await claims('2026-03-28T00:00:00Z', '2026-03-30T23:45:00Z')).toEqual([
      ['2026-03-28T01:30:00.000Z', '2026-03-28'],
      ['2026-03-29T01:00:00.000Z', '2026-03-29'],
      ['2026-03-30T00:30:00.000Z', '2026-03-30'],
    ])
    expect(localTime(Date.parse('2026-03-29T01:00:00Z'), 'Europe/Berlin')).toEqual({ date: '2026-03-29', time: '03:00' })
  })

  it('runs once on the day when Europe/Berlin has the backup time twice (02:30 on 25 October 2026), at the first one', async () => {
    await openVault().updateBackupSettings({ backup_time: '02:30', time_zone: 'Europe/Berlin' })

    expect(await claims('2026-10-24T00:00:00Z', '2026-10-26T23:45:00Z')).toEqual([
      ['2026-10-24T00:30:00.000Z', '2026-10-24'],
      ['2026-10-25T00:30:00.000Z', '2026-10-25'],
      ['2026-10-26T01:30:00.000Z', '2026-10-26'],
    ])
  })

  it('finds the next run after a change from UTC+14 to UTC-12, including a backup time of 23:45', () => {
    const after = Date.parse('2026-06-01T10:00:00Z')
    expect(nextRun(after, { backup_time: '00:00', time_zone: 'Etc/GMT+12' }, '2026-06-02').toISOString()).toBe('2026-06-03T12:00:00.000Z')
    expect(nextRun(after, { backup_time: '23:45', time_zone: 'Etc/GMT+12' }, '2026-06-02').toISOString()).toBe('2026-06-04T11:45:00.000Z')
  })

  it('gives the next run across a skipped backup time, and the tick after now when a run is due', () => {
    const berlin = { backup_time: '02:30', time_zone: 'Europe/Berlin' }

    expect(nextRun(Date.parse('2026-03-28T05:00:00Z'), berlin, '2026-03-28').toISOString()).toBe('2026-03-29T01:00:00.000Z')
    expect(nextRun(Date.parse('2026-03-28T05:07:00Z'), berlin, '2026-03-27').toISOString()).toBe('2026-03-28T05:15:00.000Z')
  })

  it('gives the first run at or after a time when the job runs every night, for the dates of residual copies', () => {
    const tokyo = { backup_time: '03:00', time_zone: 'Asia/Tokyo' }

    expect(firstRunFrom(Date.parse('2026-11-21T18:00:00Z'), tokyo).toISOString(), 'a run at that time').toBe('2026-11-21T18:00:00.000Z')
    expect(firstRunFrom(Date.parse('2026-11-21T18:07:00Z'), tokyo).toISOString(), 'that date ran at 03:00').toBe('2026-11-22T18:00:00.000Z')
    expect(firstRunFrom(Date.parse('2026-11-21T17:59:00Z'), tokyo).toISOString()).toBe('2026-11-21T18:00:00.000Z')
  })
})

describe('backup time settings', () => {
  it('give the next tick as the next run of a vault that has not run today after the backup time passed', async () => {
    await openVault().updateBackupSettings({ backup_time: '00:00', time_zone: 'Etc/GMT+12' })

    const response = await api(await dashboard(), '/backups')

    const next = Date.parse((await response.json<BackupsResponse>()).nightly.next_run_at)
    expect(next).toBe(Math.ceil(Date.now() / TICK_MS) * TICK_MS)
  })

  it('default to 03:00 in Asia/Tokyo and give the next run in that zone', async () => {
    await openVault().claimNightly(Date.now())
    const response = await api(await dashboard(), '/backups')
    const body = await response.json<BackupsResponse>()

    expect(body.settings).toMatchObject({ backup_time: '03:00', time_zone: 'Asia/Tokyo' })
    const next = Date.parse(body.nightly.next_run_at)
    expect(next).toBeGreaterThan(Date.now())
    expect(next - Date.now()).toBeLessThanOrEqual(86_400_000)
    expect(localTime(next, 'Asia/Tokyo').time).toBe('03:00')
  })

  it('saves a time and a time zone, and gives the next run at that local time', async () => {
    const session = await dashboard()
    await openVault().claimNightly(Date.now())

    const response = await api(session, '/backups', {
      method: 'PATCH',
      body: { backup_time: '23:45', time_zone: 'Europe/Berlin' },
    })

    expect(response.status).toBe(200)
    const body = await response.json<BackupsResponse>()
    expect(body.settings).toMatchObject({ backup_time: '23:45', time_zone: 'Europe/Berlin', snapshot_retention_days: 30 })
    expect(localTime(Date.parse(body.nightly.next_run_at), 'Europe/Berlin').time).toBe('23:45')
  })

  it('stores the name of a time zone in the form that Intl gives', async () => {
    const response = await api(await dashboard(), '/backups', {
      method: 'PATCH',
      body: { time_zone: 'utc' },
    })

    expect((await response.json<BackupsResponse>()).settings.time_zone).toBe('UTC')
  })

  it('refuses a time that is not in quarter hours and a name that is not a time zone', async () => {
    const session = await dashboard()
    for (const body of [
      { backup_time: '03:10' },
      { backup_time: '24:00' },
      { backup_time: '3:00' },
      { backup_time: null },
      { time_zone: 'Mars/Olympus' },
      { time_zone: '' },
      { time_zone: null },
    ]) {
      const response = await api(session, '/backups', { method: 'PATCH', body })
      expect(response.status, JSON.stringify(body)).toBe(400)
    }
    expect((await (await api(session, '/backups')).json<BackupsResponse>()).settings).toMatchObject({ backup_time: '03:00', time_zone: 'Asia/Tokyo' })
  })
})
