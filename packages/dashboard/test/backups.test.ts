import type { BackupsResponse, SnapshotSummary } from '../src/api/types'
import type { Mounted } from './harness'
import { afterEach, describe, expect, it, vi } from 'vitest'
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

function backups(overrides: { settings?: Partial<BackupsResponse['settings']>, github?: Partial<BackupsResponse['github']> } = {}): BackupsResponse {
  return {
    settings: { snapshot_retention_days: 30, github: null, ...overrides.settings },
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

describe('backups page', () => {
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
