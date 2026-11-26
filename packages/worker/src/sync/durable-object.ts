import type { Actor } from '../vault/model'
import type { SyncConfig } from './config'
import type { InstallationToken } from './github'
import type { SyncAction, SyncedFileInput, SyncedFileResult, SyncFile, SyncIssue, SyncRemote } from './model'
import { DurableObject } from 'cloudflare:workers'
import { parseSignInConfig } from '../auth/config'
import { VAULT_NAME, vaultStub } from '../vault/stub'
import { remoteName, syncConfig } from './config'
import { parseSyncedFile, planInbound } from './engine'
import { branchHead, compareCommits, diffTrees, GitHubError, installationToken, readBlob, readTree, tokenExpiresSoon } from './github'
import { SYNC_ACTOR_CLIENT, SYNC_ACTOR_NAME } from './model'

export interface SyncStatus {
  synced_commit: string | null
  last_run_at: string | null
  last_error: string | null
  issues: SyncIssue[]
}

export type StartResult
  = | { status: 'started' }
    | { status: 'disabled' | 'not_installed', message: string }

type Run = 'done' | 'more'

const SYNCED_KEY = 'synced_commit'
const PENDING_KEY = 'pending_head'
const TOKEN_KEY = 'installation_token'
const LAST_RUN_KEY = 'last_run_at'
const LAST_ERROR_KEY = 'last_error'
const REMOTE_KEY = 'remote'
const FAILURES_KEY = 'failed_runs'
// The Workers Free plan allows 50 subrequests for each invocation. One alarm shares them over all its inbound runs;
// GitHub calls and vault calls both count.
const SUBREQUESTS_PER_INVOCATION = 50
// The token (2 calls when it is renewed), the branch head (2 when it is missing), and the comparison or the tree.
const PULL_COST = 5
// Each read file costs a blob fetch and a vault call. A removed file costs a vault call.
const FILE_COST = 2
const REMOVE_COST = 1
// A failed alarm schedules the next one itself, because Cloudflare stops retrying a throwing alarm after 6 retries.
const RETRY_FIRST_MS = 10_000
const RETRY_MAX_MS = 30 * 60_000

interface IssueRow extends Record<string, SqlStorageValue> {
  path: string
  reason: SyncIssue['reason']
  message: string
  commit_sha: string
  at: string
}

interface FileRow extends SyncFile, Record<string, SqlStorageValue> {}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}

// A 401 or 404 can mean that the cached token lost the repository (the App was removed from it), so the next call makes a new one.
function refusesToken(error: unknown): boolean {
  return error instanceof GitHubError && (error.status === 401 || error.status === 404)
}

// One-way sync, Git to Kioku. Each run applies the files that changed between the synced commit and the branch head. Before
// the first run there is no synced commit, so the run imports every note file of the head tree. Kioku never writes to Git.
export class GitSync extends DurableObject<Env> {
  private readonly vault: string
  private queue: Promise<unknown> = Promise.resolve()
  private subrequests = SUBREQUESTS_PER_INVOCATION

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

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => undefined)
    return run
  }

  // The webhook's `after` only wakes the object: the run reads the branch head itself, so a late or lost delivery cannot move the sync back.
  async notify(after: string): Promise<void> {
    this.ctx.storage.kv.put(PENDING_KEY, after)
    await this.ctx.storage.setAlarm(Date.now())
  }

  // A run now from the branch head (the dashboard and the nightly job): it repairs a lost webhook delivery.
  async run(): Promise<SyncStatus> {
    await this.notify('run')
    return this.status()
  }

  // `kioku sync init` starts the first run here. It checks the setup first, so the CLI can wait for new secrets or the installation.
  async start(): Promise<StartResult> {
    const connection = this.connection()
    if (!connection)
      return { status: 'disabled', message: `Git sync is off for vault ${this.vault}: set the GITHUB_SYNC_* secrets and list the vault in GITHUB_SYNC_REPOS.` }
    const { config, remote } = connection
    try {
      await this.token(config, remote)
    }
    catch (error) {
      if (error instanceof GitHubError && error.status === 404)
        return { status: 'not_installed', message: `the sync GitHub App is not installed on ${remote.owner}/${remote.repo}. Install it on that repository, then start again.` }
      throw error
    }
    await this.run()
    return { status: 'started' }
  }

  clearIssues(): void {
    this.ctx.storage.sql.exec('DELETE FROM issues')
  }

  // The file of the first of `noteIds` that the sync owns, or null. While sync is off, the sync owns no note.
  ownedFile(noteIds: string[]): string | null {
    if (!this.connection())
      return null
    for (const id of noteIds) {
      const row = this.ctx.storage.sql.exec<{ path: string }>('SELECT path FROM files WHERE note_id = ? LIMIT 1', id).toArray()[0]
      if (row)
        return row.path
    }
    return null
  }

  // A failed run keeps its pending head, records the error, and schedules the next alarm with a backoff that doubles up to
  // RETRY_MAX_MS. A push (notify) or a run now (run) wakes the object at once.
  async alarm(): Promise<void> {
    const { kv } = this.ctx.storage
    await this.serial(async () => {
      this.subrequests = SUBREQUESTS_PER_INVOCATION
      try {
        const run = await this.cycle()
        kv.put(LAST_RUN_KEY, new Date().toISOString())
        kv.delete(LAST_ERROR_KEY)
        kv.delete(FAILURES_KEY)
        if (run === 'more')
          await this.ctx.storage.setAlarm(Date.now())
      }
      catch (error) {
        const failures = (kv.get<number>(FAILURES_KEY) ?? 0) + 1
        kv.put(FAILURES_KEY, failures)
        kv.put(LAST_ERROR_KEY, errorMessage(error))
        if (refusesToken(error))
          kv.delete(TOKEN_KEY)
        const delay = Math.min(RETRY_FIRST_MS * 2 ** (failures - 1), RETRY_MAX_MS)
        console.error('git sync run failed; the next alarm tries again', {
          vault: this.vault,
          failures,
          delay,
          error: errorMessage(error),
        })
        await this.ctx.storage.setAlarm(Date.now() + delay)
      }
    })
  }

  private spend(cost: number): boolean {
    if (this.subrequests < cost)
      return false
    this.subrequests -= cost
    return true
  }

  // A push that arrives during a run sets the pending head again, so the loop runs once more.
  private async cycle(): Promise<Run> {
    const { kv } = this.ctx.storage
    for (let pending = kv.get<string>(PENDING_KEY); pending !== undefined; pending = kv.get<string>(PENDING_KEY)) {
      kv.delete(PENDING_KEY)
      const keep = () => kv.get(PENDING_KEY) === undefined && kv.put(PENDING_KEY, pending)
      try {
        if (await this.pull() === 'more') {
          keep()
          return 'more'
        }
      }
      catch (error) {
        keep()
        throw error
      }
    }
    return 'done'
  }

  status(): SyncStatus {
    const { kv, sql } = this.ctx.storage
    this.connection()
    return {
      synced_commit: kv.get<string>(SYNCED_KEY) ?? null,
      last_run_at: kv.get<string>(LAST_RUN_KEY) ?? null,
      last_error: kv.get<string>(LAST_ERROR_KEY) ?? null,
      issues: sql.exec<IssueRow>('SELECT path, reason, message, commit_sha, at FROM issues ORDER BY at DESC, path').toArray().map(row => ({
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

  // The sync state belongs to one remote. When the vault now syncs with another repository or branch, the state of the old
  // one is cleared, so the next run imports the new repository. State from before the remote was recorded belongs to the current remote.
  private connection(): { config: SyncConfig, remote: SyncRemote } | null {
    const config = syncConfig(this.env)
    const remote = config?.remotes.find(entry => entry.vault === this.vault)
    if (!config || !remote)
      return null
    const { kv, sql } = this.ctx.storage
    const name = remoteName(remote)
    const recorded = kv.get<string>(REMOTE_KEY)
    if (recorded !== name) {
      this.ctx.storage.transactionSync(() => {
        if (recorded !== undefined) {
          sql.exec('DELETE FROM files')
          sql.exec('DELETE FROM issues')
          for (const key of [
            SYNCED_KEY,
            PENDING_KEY,
            TOKEN_KEY,
            FAILURES_KEY,
            LAST_ERROR_KEY,
          ])
            kv.delete(key)
        }
        kv.put(REMOTE_KEY, name)
      })
    }
    return { config, remote }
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

  // One run from the synced commit to the branch head. 'more' means that the run stopped at the subrequest limit and the
  // next alarm continues: the synced commit stays, and each file that the run applied is an echo the next time.
  private async pull(): Promise<Run> {
    const { kv, sql } = this.ctx.storage
    const connection = this.connection()
    if (!connection) {
      console.warn('git sync push ignored: sync is off', { vault: this.vault })
      return 'done'
    }
    if (!this.spend(PULL_COST))
      return 'more'
    const { config, remote } = connection
    const token = await this.token(config, remote)
    const head = await branchHead(token, remote)
    if (head === null)
      return 'done'
    const synced = kv.get<string>(SYNCED_KEY)
    if (head === synced)
      return 'done'
    const comparison = synced === undefined
      ? undefined
      : await compareCommits(token, remote, synced, head)
    // Before the first run and after a force push, the head tree is compared with the sync state.
    const changes = comparison && (comparison.status === 'ahead' || comparison.status === 'identical')
      ? comparison.files
      : diffTrees(this.files().map(row => ({ path: row.path, sha: row.blob_sha })), await readTree(token, remote, head))
    const gone = new Set(changes.flatMap(change => change.status === 'removed'
      ? [change.path]
      : change.status === 'renamed'
        ? [change.previous_path!]
        : []))
    for (const path of gone)
      sql.exec('DELETE FROM issues WHERE path = ? AND blob_sha IS NOT NULL', path)
    const failed = new Map(sql.exec<{ path: string, blob_sha: string | null }>('SELECT path, blob_sha FROM issues').toArray().map(row => [row.path, row.blob_sha]))
    const actor = this.actor()
    const vault = vaultStub(this.env, this.vault)
    for (const action of planInbound(this.files(), changes)) {
      if (action.kind === 'echo')
        continue
      if (action.kind === 'skip') {
        this.issue(action.issue, head, null)
        continue
      }
      if (action.kind === 'apply' && failed.get(action.path) === action.blob_sha)
        continue
      if (!this.spend(action.kind === 'archive'
        ? REMOVE_COST
        : FILE_COST)) {
        return 'more'
      }
      if (action.kind === 'archive') {
        await this.archive(action, head, actor)
        continue
      }
      const parsed = parseSyncedFile(action, await readBlob(token, remote, action.blob_sha))
      if (parsed.kind === 'skip') {
        this.issue(parsed.issue, head, action.blob_sha)
        continue
      }
      const result = await vault.applySyncedFile(actor, this.withMovedNote(action, parsed.input, gone))
      this.applied(action, result, head)
    }
    kv.put(SYNCED_KEY, head)
    return 'done'
  }

  // An added file with an `id` that the sync state tracks at another path is that note moved when the other path is `gone`
  // in the same change set. While the other file stays, the added file is a copy of it, so it becomes a new note.
  private withMovedNote(action: Extract<SyncAction, { kind: 'apply' }>, input: SyncedFileInput, gone: ReadonlySet<string>): SyncedFileInput {
    if (action.note_id !== null || input.id === null)
      return input
    const rows = this.ctx.storage.sql.exec<{ path: string }>('SELECT path FROM files WHERE note_id = ?', input.id).toArray()
    return rows.length === 0 || rows.some(row => gone.has(row.path))
      ? input
      : { ...input, id: null }
  }

  // A removed file archives its active note. An added file with the same `id` already moved the note (its row is gone), so
  // nothing is archived.
  private async archive(action: Extract<SyncAction, { kind: 'archive' }>, commit: string, actor: Actor): Promise<void> {
    const { sql } = this.ctx.storage
    const row = sql.exec<{ path: string }>('SELECT path FROM files WHERE path = ? AND note_id = ?', action.path, action.note_id).toArray()[0]
    if (!row)
      return
    await vaultStub(this.env, this.vault).archiveSyncedNote(actor, {
      id: action.note_id,
      reason: `Git sync: ${action.path} was removed in commit ${commit.slice(0, 7)}`,
    })
    this.ctx.storage.transactionSync(() => {
      sql.exec('DELETE FROM files WHERE path = ?', action.path)
      sql.exec('DELETE FROM issues WHERE path = ?', action.path)
    })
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
