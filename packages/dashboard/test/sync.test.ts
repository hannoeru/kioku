import type { SyncStatusResponse } from '../src/api/types'
import type { Mounted } from './harness'
import { afterEach, describe, expect, it } from 'vitest'
import { formatRelative } from '../src/lib/format'
import { issueCommit, syncedCommit, syncIssue, syncOff, syncOn } from './fixtures'
import { FakeServer, mountApp, pageText } from './harness'

const statusPath = 'GET /api/v1/vaults/personal/sync'
let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
})

async function openSync(status: SyncStatusResponse, server = new FakeServer()) {
  server.on(statusPath, status)
  mounted = await mountApp('/settings/sync', server)
  return server
}

function link(name: string): HTMLAnchorElement {
  const found = document.body.querySelector<HTMLAnchorElement>(`a[aria-label="${name}"]`)
    ?? [
      ...document.body.querySelectorAll('a'),
    ].find(candidate => candidate.textContent?.trim() === name)
  if (!found)
    throw new Error(`no link ${name} in:\n${document.body.textContent}`)
  return found
}

function indicator(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[data-sync-state]')
}

function alertText(): string | undefined {
  return document.body.querySelector('[role="alert"]')?.textContent ?? undefined
}

describe('git sync settings', () => {
  it('explains Git sync and the init command when sync is off, and shows no sidebar indicator', async () => {
    await openSync(syncOff)

    expect(pageText()).toContain('Git sync is off for the vault personal.')
    expect(pageText()).toContain('pnpm kioku sync init')
    expect(link('Read the Git sync guide').href).toBe('https://github.com/hannoeru/kioku/blob/main/docs/sync.md')
    expect(pageText()).not.toContain('Sync now')
    expect(indicator()).toBeNull()
  })

  it('shows the remote, the synced commit and the last run, and marks the vault ok when nothing waits', async () => {
    await openSync(syncOn())

    expect(link('owner/kioku-vault-personal').href).toBe('https://github.com/owner/kioku-vault-personal')
    expect(link('Branch main on GitHub').href).toBe('https://github.com/owner/kioku-vault-personal/tree/main')
    const commit = link(`Commit ${syncedCommit} on GitHub`)
    expect(commit.textContent?.trim()).toBe('0123456')
    expect(commit.href).toBe(`https://github.com/owner/kioku-vault-personal/commit/${syncedCommit}`)
    expect(pageText()).toContain(formatRelative(syncOn().last_run_at!))
    expect(pageText()).toContain('Nothing. Git has every change.')
    expect(pageText()).toContain('No issues. Every file in Git is in the vault.')
    expect(alertText()).toBeUndefined()
    expect(indicator()?.dataset.syncState).toBe('ok')
    expect(indicator()?.getAttribute('aria-label')).toBe('Git sync is up to date')
  })

  it('counts the notes that wait for the next outbound commit and marks the vault pending', async () => {
    await openSync(syncOn({ pending_outbound: 3 }))

    expect(pageText()).toContain('3 notes wait for the next commit')
    expect(indicator()?.dataset.syncState).toBe('pending')
    expect(indicator()?.getAttribute('aria-label')).toBe('Git sync: 3 notes wait for the next commit')
  })

  it('shows the last error in an alert and marks the vault as failed, also when changes wait', async () => {
    await openSync(syncOn({ pending_outbound: 1, last_error: 'GitHub answered 502.' }))

    expect(alertText()).toContain('The last sync run failed.')
    expect(alertText()).toContain('GitHub answered 502.')
    expect(indicator()?.dataset.syncState).toBe('error')
  })

  it('lists each issue with its file, reason, message, commit link and time', async () => {
    await openSync(syncOn({
      issues: [syncIssue],
    }))

    const row = [
      ...document.body.querySelectorAll('tbody tr'),
    ].map(tr => tr.textContent ?? '')
    expect(row).toHaveLength(1)
    expect(row[0]).toContain('Meeting notes.md')
    expect(row[0]).toContain('too large')
    expect(row[0]).toContain('The file is larger than 64 KB.')
    expect(row[0]).toContain(formatRelative(syncIssue.at))
    const commit = link(`Commit ${issueCommit} on GitHub`)
    expect(commit.textContent?.trim()).toBe('fedcba9')
    expect(commit.href).toBe(`https://github.com/owner/kioku-vault-personal/commit/${issueCommit}`)
  })

  it('shows the vault from ?vault= and keeps it in the Git sync links', async () => {
    const server = new FakeServer({
      vaults: ['personal', 'work'],
    })
    server.on('GET /api/v1/vaults/work/sync', syncOff)
    mounted = await mountApp('/settings/sync?vault=work', server)

    expect(pageText()).toContain('Git sync is off for the vault work.')
    const syncLinks = [
      ...document.body.querySelectorAll<HTMLAnchorElement>('a'),
    ].filter(a => a.textContent?.trim() === 'Git sync')
    expect(syncLinks.length).toBeGreaterThan(0)
    expect(syncLinks.map(a => a.getAttribute('href'))).toEqual(syncLinks.map(() => '/settings/sync?vault=work'))
  })
})

describe('formatRelative', () => {
  const now = Date.parse('2026-11-22T12:00:00.000Z')

  it('names the largest whole unit of the distance', () => {
    expect(formatRelative('2026-11-22T11:55:00.000Z', now)).toBe(new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-5, 'minute'))
    expect(formatRelative('2026-11-20T12:00:00.000Z', now)).toBe(new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-2, 'day'))
  })

  it('returns text that is not a date unchanged', () => {
    expect(formatRelative('soon', now)).toBe('soon')
  })
})
