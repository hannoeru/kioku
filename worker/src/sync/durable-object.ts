import type { Actor } from '../vault/model'
import type { SyncConfig } from './config'
import type { InstallationToken } from './github'
import type { SyncAction, SyncedFileResult, SyncFile, SyncIssue, SyncRemote } from './model'
import { DurableObject } from 'cloudflare:workers'
import { parseSignInConfig } from '../auth/config'
import { VAULT_NAME, vaultStub } from '../vault/stub'
import { syncConfig } from './config'
import { isNoteFile, noteFilePath, parseSyncedFile, planInbound } from './engine'
import { branchHead, compareCommits, createCommit, diffTrees, gitBlobSha, GitHubError, installationToken, readBlob, readTree, tokenExpiresSoon, updateRef } from './github'
import { SYNC_ACTOR_CLIENT, SYNC_ACTOR_NAME } from './model'

export interface SyncStatus {
  synced_commit: string | null
  issues: SyncIssue[]
}

export type SeedResult
  = | { status: 'seeded', commit: string, files: number }
    | { status: 'disabled' | 'not_installed' | 'no_branch' | 'not_empty' | 'not_fast_forward', message: string }

const SYNCED_KEY = 'synced_commit'
const PENDING_KEY = 'pending_head'
const TOKEN_KEY = 'installation_token'
// The Workers Free plan allows 50 subrequests for each invocation. Each read file costs a blob fetch and a vault call.
const BLOB_READS_PER_RUN = 20
const NOT_EMPTY_LISTED = 10
const decoder = new TextDecoder()

interface IssueRow extends Record<string, SqlStorageValue> {
  path: string
  reason: SyncIssue['reason']
  message: string
  commit_sha: string
  at: string
}

interface FileRow extends SyncFile, Record<string, SqlStorageValue> {}

export class GitSync extends DurableObject<Env> {
  private readonly vault: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    const name = ctx.id.name
    if (name === undefined || !VAULT_NAME.test(name))
      throw new Error(`a GitSync Durable Object needs a vault name that matches ${VAULT_NAME.source}`)
    this.vault = name
    const { sql } = ctx.storage
    sql.exec('CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, note_id TEXT NOT NULL, version INTEGER NOT NULL, blob_sha TEXT NOT NULL)')
    sql.exec('CREATE INDEX IF NOT EXISTS files_note_id ON files (note_id)')
    sql.exec('CREATE TABLE IF NOT EXISTS issues (path TEXT PRIMARY KEY, reason TEXT NOT NULL, message TEXT NOT NULL, commit_sha TEXT NOT NULL, blob_sha TEXT, at TEXT NOT NULL)')
  }

  // Inbound work and the seed run one after the other, never two at once.
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  // The webhook's `after` only wakes the object: the run reads the branch head itself, so a late or lost delivery cannot move the sync back.
  async notify(after: string): Promise<void> {
    this.ctx.storage.kv.put(PENDING_KEY, after)
    if (await this.ctx.storage.getAlarm() === null)
      await this.ctx.storage.setAlarm(Date.now())
  }

  // A push that arrives during a run sets the pending head again, so the loop runs once more. A failed run keeps it pending, and the alarm retries.
  async alarm(): Promise<void> {
    const { kv } = this.ctx.storage
    await this.serial(async () => {
      for (let pending = kv.get<string>(PENDING_KEY); pending !== undefined; pending = kv.get<string>(PENDING_KEY)) {
        kv.delete(PENDING_KEY)
        const keep = () => kv.get(PENDING_KEY) === undefined && kv.put(PENDING_KEY, pending)
        try {
          if (await this.pull() === 'more') {
            keep()
            await this.ctx.storage.setAlarm(Date.now())
            return
          }
        }
        catch (error) {
          keep()
          throw error
        }
      }
    })
  }

  status(): SyncStatus {
    return {
      synced_commit: this.ctx.storage.kv.get<string>(SYNCED_KEY) ?? null,
      issues: this.ctx.storage.sql.exec<IssueRow>('SELECT path, reason, message, commit_sha, at FROM issues ORDER BY at DESC, path').toArray().map(row => ({
        path: row.path,
        reason: row.reason,
        message: row.message,
        commit: row.commit_sha,
        at: row.at,
      })),
    }
  }

  files(): SyncFile[] {
    return this.ctx.storage.sql.exec<FileRow>('SELECT note_id, path, version, blob_sha FROM files ORDER BY path').toArray()
  }

  seed(): Promise<SeedResult> {
    return this.serial(() => this.seedNow())
  }

  private connection(): { config: SyncConfig, remote: SyncRemote } | null {
    const config = syncConfig(this.env)
    const remote = config?.remotes.find(entry => entry.vault === this.vault)
    return config && remote
      ? { config, remote }
      : null
  }

  private async token(config: SyncConfig, remote: SyncRemote): Promise<string> {
    const cached = this.ctx.storage.kv.get<InstallationToken>(TOKEN_KEY)
    if (cached && !tokenExpiresSoon(cached.expires_at))
      return cached.token
    const fresh = await installationToken(config.app, remote)
    this.ctx.storage.kv.put(TOKEN_KEY, fresh)
    return fresh.token
  }

  private actor(): Actor {
    const [githubId] = parseSignInConfig(this.env).allowedGithubIds
    if (githubId === undefined)
      throw new Error('ALLOWED_GITHUB_IDS is empty, so Git sync has no owner to write as')
    return { clientId: SYNC_ACTOR_CLIENT, clientName: SYNC_ACTOR_NAME, githubId }
  }

  private async seedNow(): Promise<SeedResult> {
    const connection = this.connection()
    if (!connection)
      return { status: 'disabled', message: `Git sync is off for vault ${this.vault}: set the GITHUB_SYNC_* secrets and list the vault in GITHUB_SYNC_REPOS.` }
    const synced = this.ctx.storage.kv.get<string>(SYNCED_KEY)
    if (synced !== undefined)
      return { status: 'seeded', commit: synced, files: this.ctx.storage.sql.exec<{ files: number }>('SELECT count(*) AS files FROM files').one().files }
    const { config, remote } = connection
    const where = `${remote.owner}/${remote.repo}`
    let token: string
    try {
      token = await this.token(config, remote)
    }
    catch (error) {
      if (error instanceof GitHubError && error.status === 404)
        return { status: 'not_installed', message: `the sync GitHub App is not installed on ${where}. Install it on that repository, then seed again.` }
      throw error
    }
    const head = await branchHead(token, remote)
    const existing = head === null
      ? []
      : (await readTree(token, remote, head)).filter(entry => isNoteFile(entry.path)).map(entry => entry.path)
    if (existing.length > 0)
      return { status: 'not_empty', message: `branch ${remote.branch} of ${where} already has ${existing.length} note files, such as ${existing.slice(0, NOT_EMPTY_LISTED).join(', ')}. Seed only an empty branch.` }

    const vault = vaultStub(this.env, this.vault)
    const files: { path: string, content: string, row: SyncFile }[] = []
    let after: string | null = null
    do {
      const page = await vault.exportPage(after)
      for (const file of page.files) {
        if (file.status !== 'active')
          continue
        const path = noteFilePath(file.path)
        files.push({
          path,
          content: decoder.decode(file.data),
          row: {
            note_id: file.id,
            path,
            version: file.version,
            blob_sha: await gitBlobSha(file.data),
          },
        })
      }
      after = page.next
    } while (after !== null)

    let commit = head
    if (files.length > 0) {
      commit = await createCommit(token, remote, {
        parent: head,
        message: `Seed ${files.length} notes from Kioku vault ${this.vault}`,
        files: files.map(({ path, content }) => ({ path, content })),
      })
      if (await updateRef(token, remote, { sha: commit, create: head === null }) === 'not_fast_forward')
        return { status: 'not_fast_forward', message: `branch ${remote.branch} of ${where} moved during the seed. Seed again.` }
    }
    if (commit === null)
      return { status: 'no_branch', message: `${where} is empty and vault ${this.vault} has no active notes, so there is nothing to seed. Add a README to the repository, then seed again.` }
    this.ctx.storage.transactionSync(() => {
      for (const { row } of files)
        this.ctx.storage.sql.exec('INSERT OR REPLACE INTO files (path, note_id, version, blob_sha) VALUES (?, ?, ?, ?)', row.path, row.note_id, row.version, row.blob_sha)
      this.ctx.storage.kv.put(SYNCED_KEY, commit)
    })
    return { status: 'seeded', commit, files: files.length }
  }

  // One inbound run from the synced commit to the branch head. 'more' means that the run stopped at the read limit and the next alarm continues.
  private async pull(): Promise<'done' | 'more'> {
    const connection = this.connection()
    const synced = this.ctx.storage.kv.get<string>(SYNCED_KEY)
    if (!connection || synced === undefined) {
      console.warn('git sync push ignored', {
        vault: this.vault,
        reason: connection ? 'not seeded' : 'sync is off',
      })
      return 'done'
    }
    const { config, remote } = connection
    const token = await this.token(config, remote)
    const head = await branchHead(token, remote)
    if (head === null || head === synced)
      return 'done'
    const comparison = await compareCommits(token, remote, synced, head)
    // After a force push the head is not ahead of the synced commit, so the head tree is compared with the sync state.
    const changes = comparison.status === 'ahead' || comparison.status === 'identical'
      ? comparison.files
      : diffTrees(this.files().map(row => ({ path: row.path, sha: row.blob_sha })), await readTree(token, remote, head))
    const failed = new Map(this.ctx.storage.sql.exec<{ path: string, blob_sha: string | null }>('SELECT path, blob_sha FROM issues').toArray().map(row => [row.path, row.blob_sha]))
    const actor = this.actor()
    let reads = 0
    for (const action of planInbound(this.files(), changes)) {
      if (action.kind !== 'apply') {
        this.record(action, head)
        continue
      }
      if (failed.get(action.path) === action.blob_sha)
        continue
      if (reads === BLOB_READS_PER_RUN)
        return 'more'
      reads++
      const parsed = parseSyncedFile(action, await readBlob(token, remote, action.blob_sha))
      if (parsed.kind === 'skip') {
        this.issue(parsed.issue, head, action.blob_sha)
        continue
      }
      const result = await vaultStub(this.env, this.vault).applySyncedFile(actor, parsed.input)
      this.applied(action, result, head)
    }
    this.ctx.storage.kv.put(SYNCED_KEY, head)
    return 'done'
  }

  private record(action: Exclude<SyncAction, { kind: 'apply' }>, commit: string): void {
    switch (action.kind) {
      case 'echo':
        return
      case 'skip':
        return this.issue(action.issue, commit, null)
      case 'rename':
        return this.issue({ path: action.to, reason: 'unsupported', message: `the file moved from ${action.from}, and Kioku does not sync renames yet. The note keeps its old path; move the file back, or rename the note in Kioku.` }, commit, null)
      case 'archive':
        return this.issue({ path: action.path, reason: 'unsupported', message: 'the file was removed, and Kioku does not sync removals yet. The note stays active; archive it in Kioku.' }, commit, null)
    }
  }

  private applied(action: Extract<SyncAction, { kind: 'apply' }>, result: SyncedFileResult, commit: string): void {
    const { path, blob_sha } = action
    switch (result.status) {
      case 'created':
      case 'updated':
      case 'unchanged':
        this.ctx.storage.transactionSync(() => {
          const { sql } = this.ctx.storage
          sql.exec('DELETE FROM files WHERE note_id = ? AND path != ?', result.id, path)
          sql.exec('INSERT OR REPLACE INTO files (path, note_id, version, blob_sha) VALUES (?, ?, ?, ?)', path, result.id, result.version, blob_sha)
          sql.exec('DELETE FROM issues WHERE path = ?', path)
        })
        return
      case 'conflict':
        return this.issue({ path, reason: 'conflict', message: `note ${result.id} changed in Kioku (now version ${result.current_version}) after the last sync of this file. Kioku kept its version and did not apply the file; copy your change into the note in Kioku.` }, commit, blob_sha)
      case 'rejected':
        return this.issue({ path, reason: 'rejected', message: `${result.message} Kioku did not apply the file, but the secret is in the Git history: rotate it.` }, commit, blob_sha)
      case 'tombstoned':
        return this.issue({ path, reason: 'tombstoned', message: `the owner deleted this content on ${result.deleted_at}, so Kioku does not import it again.` }, commit, blob_sha)
      case 'invalid':
        return this.issue({ path, reason: 'invalid', message: result.message }, commit, blob_sha)
    }
  }

  private issue(issue: Omit<SyncIssue, 'commit' | 'at'>, commit: string, blobSha: string | null): void {
    this.ctx.storage.sql.exec(
      'INSERT OR REPLACE INTO issues (path, reason, message, commit_sha, blob_sha, at) VALUES (?, ?, ?, ?, ?, ?)',
      issue.path,
      issue.reason,
      issue.message,
      commit,
      blobSha,
      new Date().toISOString(),
    )
  }
}
