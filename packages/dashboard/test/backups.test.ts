import type { BackupsResponse, SnapshotSummary } from '../src/api/types'
import type { Mounted } from './harness'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import { button, FakeServer, mountApp, pageText } from './harness'

let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
})

const nightly: SnapshotSummary = {
  name: '2026-11-26.zip',
  key: 'snapshots/2026-11-26.zip',
  kind: 'nightly',
  created_at: '2026-11-26T18:00:04.000Z',
  size: 2_621_440,
}

const manual: SnapshotSummary = {
  name: '2026-11-27T101530Z.zip',
  key: 'snapshots/2026-11-27T101530Z.zip',
  kind: 'manual',
  created_at: '2026-11-27T10:15:30.000Z',
  size: 2_700_000,
}

function backups(overrides: { settings?: Partial<BackupsResponse['settings']>, github?: Partial<BackupsResponse['github']>, next_run_at?: string } = {}): BackupsResponse {
  return {
    settings: {
      snapshot_retention_days: 30,
      github: null,
      backup_time: '03:00',
      time_zone: 'Asia/Tokyo',
      ...overrides.settings,
    },
    nightly: { next_run_at: overrides.next_run_at ?? '2026-11-27T18:00:00.000Z' },
    github: {
      set_up: true,
      running_since: null,
      last_run: null,
      last_commit: null,
      ...overrides.github,
    },
  }
}

const target = { repository: 'owner/kioku-backup', branch: 'main' }

async function open(server: FakeServer) {
  mounted = await mountApp('/settings/backups', server)
  return mounted
}

function downloadLinks(): string[] {
  return [
    ...document.body.querySelectorAll<HTMLAnchorElement>('a[download]'),
  ].map(link => link.getAttribute('href')!)
}

function option(label: string): HTMLElement {
  return [
    ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find(element => element.textContent?.trim() === label)!
}

describe('backups page', () => {
  it('shows the backup time, the next run in its time zone, and the time in the snapshot and GitHub sections', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups({
        settings: { github: target },
      }))
      .on('GET /api/v1/snapshots', { snapshots: [] })
    await open(server)

    await vi.waitFor(() => expect(document.body.querySelector('[aria-label="Next run"]')).not.toBeNull())
    const next = document.body.querySelector('[aria-label="Next run"] time')!
    expect(next.getAttribute('datetime')).toBe('2026-11-27T18:00:00.000Z')
    expect(next.textContent, 'the time in Asia/Tokyo').toContain('3:00')
    expect(next.textContent).toContain('28')
    expect(document.body.querySelector('button[aria-label="Backup time"]')!.textContent).toContain('03:00')
    expect(document.body.querySelector('button[aria-label="Time zone"]')!.textContent).toContain('Asia/Tokyo')
    expect(pageText()).toContain('Kioku saves one every night at 03:00 (Asia/Tokyo).')
    expect(pageText()).toContain('The first nightly snapshot comes at 03:00 (Asia/Tokyo)')
    expect(pageText()).toContain('Every night at 03:00 (Asia/Tokyo), Kioku commits each note')
    expect(pageText()).toContain('The first backup runs at 03:00 (Asia/Tokyo), or back up now.')
    expect(pageText()).toContain('already passed today')
  })

  it('saves a new backup time and the time zone of the browser, then shows the next run from the server', async () => {
    const browserZone = new Intl.DateTimeFormat().resolvedOptions().timeZone
    const zone = browserZone === 'Europe/Berlin'
      ? 'America/New_York'
      : 'Europe/Berlin'
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups({
        settings: { time_zone: zone },
      }))
      .on('GET /api/v1/snapshots', { snapshots: [] })
      .on('PATCH /api/v1/backups', backups({
        settings: { backup_time: '23:45', time_zone: browserZone },
        next_run_at: '2026-11-28T23:45:00.000Z',
      }))
    await open(server)
    await vi.waitFor(() => expect(document.body.querySelector('button[aria-label="Backup time"]')).not.toBeNull())
    expect(button('Save').disabled, 'nothing changed').toBe(true)

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Backup time"]')!.click()
    await vi.waitFor(() => expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(96))
    option('23:45').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    button(`Use the zone of this browser, ${browserZone}`).click()
    await vi.waitFor(() => expect(button('Save').disabled).toBe(false))
    button('Save').click()

    await vi.waitFor(() => expect(server.callsTo('PATCH /api/v1/backups')[0]?.body).toEqual({ backup_time: '23:45', time_zone: browserZone }))
    await vi.waitFor(() => expect(pageText()).toContain(`The backups now run every night at 23:45 (${browserZone}).`))
    expect(document.body.querySelector('[aria-label="Next run"] time')!.getAttribute('datetime')).toBe('2026-11-28T23:45:00.000Z')
  })

  it('finds a time zone by search in the list of every IANA zone', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups())
      .on('GET /api/v1/snapshots', { snapshots: [] })
      .on('PATCH /api/v1/backups', backups({
        settings: { time_zone: 'Pacific/Auckland' },
      }))
    const app = await open(server)
    await vi.waitFor(() => expect(document.body.querySelector('button[aria-label="Time zone"]')).not.toBeNull())

    document.body.querySelector<HTMLButtonElement>('button[aria-label="Time zone"]')!.click()
    await vi.waitFor(() => expect(document.body.querySelectorAll('[role="option"]').length, 'every IANA zone').toBeGreaterThan(300))
    const search = document.body.querySelector<HTMLInputElement>('input[placeholder="Search time zones"]')!
    search.value = 'auckland'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.waitFor(() => expect([
      ...document.body.querySelectorAll('[role="option"]'),
    ].map(element => element.textContent?.trim())).toEqual(['Pacific/Auckland']))
    option('Pacific/Auckland').click()
    await vi.waitFor(() => expect(document.body.querySelector('button[aria-label="Time zone"]')!.textContent).toContain('Pacific/Auckland'))
    await app.wrapper.find('form[aria-label="Backup time"]').trigger('submit')

    await vi.waitFor(() => expect(server.callsTo('PATCH /api/v1/backups')[0]?.body).toEqual({ backup_time: '03:00', time_zone: 'Pacific/Auckland' }))
  })

  it('lists the snapshots with download links and takes a snapshot now', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups())
      .on('GET /api/v1/snapshots', {
        snapshots: [nightly],
      })
      .on('GET /api/v1/snapshots', {
        snapshots: [manual, nightly],
      })
      .on('POST /api/v1/snapshots', { snapshot: manual }, 201)
    await open(server)
    await vi.waitFor(() => expect(downloadLinks()).toEqual(['/api/v1/snapshots/2026-11-26.zip']))
    expect(pageText()).toContain('2026-11-26.zip, 2.5 MB')
    expect(pageText()).toContain('Nightly')

    button('Take a snapshot now').click()

    await vi.waitFor(() => expect(downloadLinks()).toEqual([
      '/api/v1/snapshots/2026-11-27T101530Z.zip',
      '/api/v1/snapshots/2026-11-26.zip',
    ]))
    expect(server.callsTo('POST /api/v1/snapshots')).toHaveLength(1)
    expect(pageText()).toContain('Saved the snapshot 2026-11-27T101530Z.zip.')
    expect(pageText()).toContain('Taken by hand')
  })

  it('changes the snapshot retention', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups())
      .on('GET /api/v1/snapshots', { snapshots: [] })
      .on('PATCH /api/v1/backups', backups({
        settings: { snapshot_retention_days: null },
      }))
    await open(server)
    await vi.waitFor(() => expect(pageText()).toContain('No snapshots yet.'))
    const select = document.body.querySelector<HTMLButtonElement>('button[aria-label="Keep snapshots for"]')!
    expect(select.textContent).toContain('30 days')

    select.click()
    await vi.waitFor(() => expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(5))
    const forever = [
      ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find(option => option.textContent?.includes('Forever'))!
    forever.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))

    await vi.waitFor(() => expect(server.callsTo('PATCH /api/v1/backups')[0]?.body).toEqual({ snapshot_retention_days: null }))
    await vi.waitFor(() => expect(pageText()).toContain('Kioku now keeps every snapshot.'))
    expect(pageText()).toContain('Snapshots stay in R2 until you delete them there.')
  })

  it('lists the setup steps when the Worker has no GitHub App secrets, and offers no backup run', async () => {
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups({
        settings: { github: target },
        github: { set_up: false },
      }))
      .on('GET /api/v1/snapshots', { snapshots: [] })
    await open(server)

    await vi.waitFor(() => expect(pageText()).toContain('Backup to GitHub is not set up'))
    expect(pageText()).toContain('Contents, to Read and write')
    expect(pageText()).toContain('GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY')
    expect(button('Back up now').disabled).toBe(true)
    expect(pageText()).toContain('The backup starts after the setup above.')
    expect(pageText()).not.toContain('runs tonight')
  })

  it('saves the repository and branch, backs up now and shows the commit', async () => {
    const committed = {
      finished_at: new Date().toISOString(),
      result: 'committed' as const,
      commit_url: 'https://github.com/owner/kioku-backup/commit/abc123',
      changed_files: 3,
      error: null,
    }
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups())
      .on('GET /api/v1/backups', backups({
        settings: { github: target },
        github: {
          last_run: committed,
          last_commit: { at: committed.finished_at, url: committed.commit_url },
        },
      }))
      .on('GET /api/v1/snapshots', { snapshots: [] })
      .on('PATCH /api/v1/backups', backups({
        settings: { github: target },
      }))
      .on('POST /api/v1/backups/github', { run: committed })
    const app = await open(server)
    await vi.waitFor(() => expect(app.wrapper.find('form[aria-label="GitHub backup repository"]').exists()).toBe(true))

    await app.wrapper.find('input[placeholder="octocat/kioku-backup"]').setValue('owner/kioku-backup')
    await app.wrapper.find('form[aria-label="GitHub backup repository"]').trigger('submit')
    await vi.waitFor(() => expect(server.callsTo('PATCH /api/v1/backups')[0]?.body).toEqual({ github: target }))
    await vi.waitFor(() => expect(pageText()).toContain('No backup yet'))

    button('Back up now').click()

    await vi.waitFor(() => expect(pageText()).toContain('Committed 3 changed files.'))
    await vi.waitFor(() => expect(document.body.querySelector<HTMLAnchorElement>('a[href="https://github.com/owner/kioku-backup/commit/abc123"]')?.textContent).toContain('Open the last commit'))
    expect(server.callsTo('POST /api/v1/backups/github')).toHaveLength(1)
  })

  it('shows the error of a failed run and the message of a refused one', async () => {
    const failed = {
      finished_at: '2026-11-26T18:01:00.000Z',
      result: 'failed' as const,
      commit_url: null,
      changed_files: 0,
      error: 'The GitHub App is not installed on owner/kioku-backup.',
    }
    const server = new FakeServer()
      .on('GET /api/v1/backups', backups({
        settings: { github: target },
        github: { last_run: failed },
      }))
      .on('GET /api/v1/snapshots', { snapshots: [] })
      .on('POST /api/v1/backups/github', { error: 'conflict', message: 'A GitHub backup is already running (since 2026-11-27T10:00:00.000Z).' }, 409)
    await open(server)
    await vi.waitFor(() => expect(pageText()).toContain('The last backup failed'))
    expect(pageText()).toContain('The GitHub App is not installed on owner/kioku-backup.')

    button('Back up now').click()

    await vi.waitFor(() => expect(pageText()).toContain('A GitHub backup is already running'))
  })
})
