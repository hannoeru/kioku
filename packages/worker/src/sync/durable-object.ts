import type { MirrorNote } from '../markdown/note'
import type { Actor } from '../vault/model'
import type { SyncConfig } from './config'
import type { CommitFile, InstallationToken } from './github'
import type { OutboundPlan, PendingNote, SyncAction, SyncedFileInput, SyncedFileResult, SyncFile, SyncIssue, SyncRemote } from './model'
import { DurableObject } from 'cloudflare:workers'
import { parseSignInConfig } from '../auth/config'
import { VAULT_NAME, vaultStub } from '../vault/stub'
import { remoteName, syncConfig } from './config'
import { conflictCopyPath, isNoteFile, noteFilePath, notesBehind, parseSyncedFile, planInbound, planOutbound } from './engine'
import { branchHead, compareCommits, createCommit, diffTrees, gitBlobSha, GitHubError, installationToken, readBlob, readTree, tokenExpiresSoon, updateRef } from './github'
import { SYNC_ACTOR_CLIENT, SYNC_ACTOR_NAME } from './model'

export interface SyncStatus {
  synced_commit: string | null
  last_run_at: string | null
  last_error: string | null
  pending_outbound: number
  issues: SyncIssue[]
}

export type SeedResult
  = | { status: 'seeded', commit: string, files: number }
    | { status: 'disabled' | 'not_installed' | 'no_branch' | 'not_empty' | 'not_fast_forward', message: string }

type Run = 'done' | 'more'

const SYNCED_KEY = 'synced_commit'
const PENDING_KEY = 'pending_head'
const TOKEN_KEY = 'installation_token'
const LAST_RUN_KEY = 'last_run_at'
const LAST_ERROR_KEY = 'last_error'
const GENERATION_KEY = 'pending_generation'
const CATCH_UP_KEY = 'catch_up'
const REMOTE_KEY = 'remote'
const INFLIGHT_KEY = 'outbound_inflight'
const FAILURES_KEY = 'failed_runs'
// The Workers Free plan allows 50 subrequests for each invocation. One alarm shares them over all its inbound runs and
// outbound commits; GitHub calls and vault calls both count.
const SUBREQUESTS_PER_INVOCATION = 50
// The token (2 calls when it is renewed), the branch head (2 when it is missing), the check of an outbound commit
// whose ref update had no answer, and the comparison.
const PULL_COST = 6
// Each read file costs a blob fetch and a vault call. A removed file costs a vault call.
const FILE_COST = 2
const REMOVE_COST = 1
const PUSH_COST = 9
const CATCH_UP_COST = 1
// A failed alarm schedules the next one itself, because Cloudflare stops retrying a throwing alarm after 6 retries.
const RETRY_FIRST_MS = 10_000
const RETRY_MAX_MS = 30 * 60_000
// One vault call reads the notes of one outbound commit (vault exportNotes accepts up to 100 IDs).
const NOTES_PER_COMMIT = 100
const OUTBOUND_DELAY_MS = 2_000
// A user push between Kioku's read and its ref update makes the update fail; each attempt imports the push first.
const PUSH_ATTEMPTS = 3
const NOT_EMPTY_LISTED = 10
const decoder = new TextDecoder()
const encoder = new TextEncoder()

interface IssueRow extends Record<string, SqlStorageValue> {
  path: string
  reason: SyncIssue['reason']
  message: string
  commit_sha: string
  at: string
}

interface FileRow extends SyncFile, Record<string, SqlStorageValue> {}

interface PendingRow extends Record<string, SqlStorageValue> {
  note_id: string
  generation: number
  force: number
}

interface ExtraRow extends Record<string, SqlStorageValue> {
  path: string
  blob_sha: string | null
}

interface CatchUp {
  after: string | null
  enqueued: number
}

// A skipped file (invalid, too large or tombstoned) at a path that an outbound commit writes: the commit keeps the user's
// blob as a conflict copy, and the issue then names the copy.
interface KeptFile {
  path: string
  copy: string
  message: string
}

// An outbound commit and the sync state it makes. It is stored before the ref update, so when the answer to the update
// is lost, the next inbound run knows the commit as Kioku's own and does not import it as a user push.
interface Outbound {
  commit: string
  writes: SyncFile[]
  deletes: string[]
  pending: { note_id: string, generation: number }[]
  extras: string[]
  kept: KeptFile[]
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error)
}

// A 401 or 404 can mean that the cached token lost the repository (the App was removed from it), so the next call makes a new one.
function refusesToken(error: unknown): boolean {
  return error instanceof GitHubError && (error.status === 401 || error.status === 404)
}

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
    sql.exec('CREATE TABLE IF NOT EXISTS pending (note_id TEXT PRIMARY KEY, generation INTEGER NOT NULL, force INTEGER NOT NULL)')
    sql.exec('CREATE TABLE IF NOT EXISTS extra_files (path TEXT PRIMARY KEY, blob_sha TEXT)')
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

  // The vault calls this after each committed change. The first change waits OUTBOUND_DELAY_MS, and the changes that come
  // during the wait go into the same commit. Before the seed there is nothing to update: the seed writes every active note.
  async enqueue(noteIds: string[]): Promise<void> {
    if (this.ctx.storage.kv.get(SYNCED_KEY) === undefined)
      return
    this.addPending(noteIds, false)
    if (await this.ctx.storage.getAlarm() === null)
      await this.ctx.storage.setAlarm(Date.now() + OUTBOUND_DELAY_MS)
  }

  // A catch-up run now (the dashboard and the nightly job): inbound from the branch head, then a comparison of every note with
  // the sync state, then outbound for every waiting note. The comparison repairs a lost enqueue after a vault commit.
  async run(): Promise<SyncStatus> {
    this.ctx.storage.kv.put(PENDING_KEY, 'catch-up')
    this.ctx.storage.kv.put(CATCH_UP_KEY, { after: null, enqueued: 0 } satisfies CatchUp)
    await this.ctx.storage.setAlarm(Date.now())
    return this.status()
  }

  clearIssues(): void {
    this.ctx.storage.sql.exec('DELETE FROM issues')
  }

  // A failed run keeps its inbound head and its outbound notes, records the error, and schedules the next alarm with a
  // backoff that doubles up to RETRY_MAX_MS. A push (notify) or a catch-up run (run) wakes the object at once.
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

  private spend(cost: number, reserve = 0): boolean {
    if (this.subrequests < cost + reserve)
      return false
    this.subrequests -= cost
    return true
  }

  // A push that arrives during a run sets the pending head again, so the inbound loop runs once more.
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
    const compared = await this.catchUp()
    const pushed = await this.push()
    return compared === 'more'
      ? 'more'
      : pushed
  }

  // One page of the outbound catch-up for each run, so a large vault stays inside the subrequest limit of one invocation.
  private async catchUp(): Promise<Run> {
    const { kv, sql } = this.ctx.storage
    const state = kv.get<CatchUp>(CATCH_UP_KEY)
    if (state === undefined)
      return 'done'
    if (!this.connection() || kv.get(SYNCED_KEY) === undefined) {
      kv.delete(CATCH_UP_KEY)
      return 'done'
    }
    if (!this.spend(CATCH_UP_COST, PUSH_COST))
      return 'more'
    const page = await vaultStub(this.env, this.vault).noteStates(state.after)
    const files = sql.exec<FileRow>(
      'SELECT note_id, path, version, blob_sha FROM files WHERE note_id > ? AND (? IS NULL OR note_id <= ?)',
      state.after ?? '',
      page.next,
      page.next,
    ).toArray()
    const behind = notesBehind(page.notes, files)
    const enqueued = state.enqueued + behind.length
    this.ctx.storage.transactionSync(() => {
      this.addPending(behind, false)
      if (page.next === null)
        kv.delete(CATCH_UP_KEY)
      else
        kv.put(CATCH_UP_KEY, { after: page.next, enqueued } satisfies CatchUp)
    })
    if (page.next !== null)
      return 'more'
    if (enqueued > 0)
      console.warn('git sync catch-up found notes that Git did not have; the next commit writes them', { vault: this.vault, enqueued })
    return 'done'
  }

  status(): SyncStatus {
    const { kv, sql } = this.ctx.storage
    this.connection()
    return {
      synced_commit: kv.get<string>(SYNCED_KEY) ?? null,
      last_run_at: kv.get<string>(LAST_RUN_KEY) ?? null,
      last_error: kv.get<string>(LAST_ERROR_KEY) ?? null,
      pending_outbound: this.pendingCount(),
      issues: sql.exec<IssueRow>('SELECT path, reason, message, commit_sha, at FROM issues ORDER BY at DESC, path').toArray().map(row => ({
        path: row.path,
        reason: row.reason,
        message: row.message,
        commit: row.commit_sha,
        at: row.at,
      })),
    }
  }

  private pendingCount(): number {
    return this.ctx.storage.sql.exec<{ count: number }>('SELECT count(*) AS count FROM pending').one().count
  }

  files(): SyncFile[] {
    return this.ctx.storage.sql.exec<FileRow>('SELECT note_id, path, version, blob_sha FROM files ORDER BY path').toArray()
  }

  seed(): Promise<SeedResult> {
    return this.serial(async () => {
      try {
        return await this.seedNow()
      }
      catch (error) {
        if (refusesToken(error))
          this.ctx.storage.kv.delete(TOKEN_KEY)
        throw error
      }
    })
  }

  // The sync state belongs to one remote. When the vault now syncs with another repository or branch, the state of the old
  // one is cleared, so the seed runs again. State from before the remote was recorded belongs to the current remote.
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
          for (const table of [
            'files',
            'pending',
            'extra_files',
            'issues',
          ])
            sql.exec(`DELETE FROM ${table}`)
          for (const key of [
            SYNCED_KEY,
            PENDING_KEY,
            TOKEN_KEY,
            CATCH_UP_KEY,
            INFLIGHT_KEY,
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
    const skipped: OutboundPlan['skipped'] = []
    let after: string | null = null
    do {
      const page = await vault.exportPage(after)
      for (const file of page.files) {
        if (file.status !== 'active')
          continue
        const path = noteFilePath(file.path)
        if (!isNoteFile(path)) {
          skipped.push({ note_id: file.id, path })
          continue
        }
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
      const { sql, kv } = this.ctx.storage
      for (const { row } of files)
        sql.exec('INSERT OR REPLACE INTO files (path, note_id, version, blob_sha) VALUES (?, ?, ?, ?)', row.path, row.note_id, row.version, row.blob_sha)
      sql.exec('DELETE FROM pending')
      sql.exec('DELETE FROM extra_files')
      for (const note of skipped)
        this.unreadPath(note, commit)
      kv.put(SYNCED_KEY, commit)
      kv.put(LAST_RUN_KEY, new Date().toISOString())
    })
    return { status: 'seeded', commit, files: files.length }
  }

  // One inbound run from the synced commit to the branch head. 'more' means that the run stopped at the subrequest limit and the next alarm continues.
  private async pull(): Promise<Run> {
    const { kv, sql } = this.ctx.storage
    const connection = this.connection()
    if (!connection || kv.get(SYNCED_KEY) === undefined) {
      console.warn('git sync push ignored', {
        vault: this.vault,
        reason: connection ? 'not seeded' : 'sync is off',
      })
      return 'done'
    }
    if (!this.spend(PULL_COST, PUSH_COST))
      return 'more'
    const { config, remote } = connection
    const token = await this.token(config, remote)
    const head = await branchHead(token, remote)
    if (head === null)
      return 'done'
    await this.settleOutbound(token, remote, head)
    const synced = kv.get<string>(SYNCED_KEY)!
    if (head === synced)
      return 'done'
    const comparison = await compareCommits(token, remote, synced, head)
    // After a force push the head is not ahead of the synced commit, so the head tree is compared with the sync state.
    const changes = comparison.status === 'ahead' || comparison.status === 'identical'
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
        : FILE_COST, PUSH_COST)) {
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
      const result = await vault.applySyncedFile(actor, this.withTrackedBase(action, parsed.input, gone))
      this.applied(action, result, head)
    }
    kv.put(SYNCED_KEY, head)
    return 'done'
  }

  // The stored outbound commit landed when the branch head is that commit or descends from it; otherwise GitHub refused
  // the ref update or never got it.
  private async settleOutbound(token: string, remote: SyncRemote, head: string): Promise<void> {
    const outbound = this.ctx.storage.kv.get<Outbound>(INFLIGHT_KEY)
    if (outbound === undefined)
      return
    if (head === outbound.commit || (await compareCommits(token, remote, outbound.commit, head)).status === 'ahead')
      this.landed(outbound)
    else
      this.ctx.storage.kv.delete(INFLIGHT_KEY)
  }

  // An added file with an `id` that the sync state tracks at another path is that note moved when the other path is `gone`
  // in the same change set: its row is the version check, because the frontmatter `version` stays behind after inbound edits.
  // While the other file stays, the added file is a copy of it, so it becomes a new note.
  private withTrackedBase(action: Extract<SyncAction, { kind: 'apply' }>, input: SyncedFileInput, gone: ReadonlySet<string>): SyncedFileInput {
    if (action.note_id !== null || input.id === null)
      return input
    const rows = this.ctx.storage.sql.exec<FileRow>('SELECT note_id, path, version, blob_sha FROM files WHERE note_id = ?', input.id).toArray()
    if (rows.length === 0)
      return input
    const moved = rows.find(row => gone.has(row.path))
    return moved
      ? { ...input, base_version: moved.version, tracked: true }
      : { ...input, id: null, base_version: null }
  }

  // A removed file archives its active note. An added file with the same `id` already moved the note (its row is gone), so
  // nothing is archived. A note that changed in Kioku after the file's last sync is still archived, with a conflict issue.
  private async archive(action: Extract<SyncAction, { kind: 'archive' }>, commit: string, actor: Actor): Promise<void> {
    const { sql } = this.ctx.storage
    const row = sql.exec<FileRow>('SELECT note_id, path, version, blob_sha FROM files WHERE path = ? AND note_id = ?', action.path, action.note_id).toArray()[0]
    if (!row)
      return
    const result = await vaultStub(this.env, this.vault).archiveSyncedNote(actor, {
      id: action.note_id,
      base_version: row.version,
      reason: `Git sync: ${action.path} was removed in commit ${commit.slice(0, 7)}`,
    })
    this.ctx.storage.transactionSync(() => {
      sql.exec('DELETE FROM files WHERE path = ?', action.path)
      sql.exec('DELETE FROM issues WHERE path = ?', action.path)
      if (result.status === 'archived' && result.conflict)
        this.issue({ path: action.path, reason: 'conflict', message: `you removed this file, but note ${action.note_id} changed in Kioku after the last sync of the file. Kioku archived the note in version ${result.version}; un-archive it to keep the Kioku change.` }, commit, null)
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
      case 'conflict':
        return this.conflict(action, result, commit)
      case 'rejected':
        return this.issue({ path, reason: 'rejected', message: `${result.message} Kioku did not apply the file, but the secret is in the Git history: rotate it.` }, commit, blob_sha)
      case 'tombstoned':
        return this.issue({ path, reason: 'tombstoned', message: `the owner deleted this content on ${result.deleted_at}, so Kioku does not import it again.` }, commit, blob_sha)
      case 'invalid':
        return this.issue({ path, reason: 'invalid', message: result.message }, commit, blob_sha)
    }
  }

  // The note stays as Kioku has it. The next outbound commit keeps the user's blob as a conflict copy, deletes the user's file
  // (the note's own file is written over it when the paths are the same), and writes the current note.
  private conflict(action: Extract<SyncAction, { kind: 'apply' }>, result: Extract<SyncedFileResult, { status: 'conflict' }>, commit: string): void {
    const { sql } = this.ctx.storage
    const pendingCopies = new Set(sql.exec<{ path: string }>('SELECT path FROM extra_files').toArray().map(row => row.path))
    const copy = conflictCopyPath(action.path, new Date(), pendingCopies)
    this.ctx.storage.transactionSync(() => {
      sql.exec('INSERT INTO extra_files (path, blob_sha) VALUES (?, ?)', copy, action.blob_sha)
      sql.exec('INSERT OR REPLACE INTO extra_files (path, blob_sha) VALUES (?, NULL)', action.path)
      this.addPending([result.id], true)
      this.issue({ path: action.path, reason: 'conflict', message: `note ${result.id} changed in Kioku (now version ${result.current_version}) after the last sync of this file. Kioku kept its version and saved your file as ${copy}; copy your change into the note.` }, commit, action.blob_sha)
    })
  }

  private addPending(noteIds: readonly string[], force: boolean): void {
    const { kv, sql } = this.ctx.storage
    for (const id of new Set(noteIds)) {
      const generation = (kv.get<number>(GENERATION_KEY) ?? 0) + 1
      kv.put(GENERATION_KEY, generation)
      sql.exec(
        'INSERT INTO pending (note_id, generation, force) VALUES (?, ?, ?) ON CONFLICT (note_id) DO UPDATE SET generation = excluded.generation, force = max(force, excluded.force)',
        id,
        generation,
        Number(force),
      )
    }
  }

  // One outbound commit on top of the synced commit, never over a commit that inbound has not imported. A ref update that is
  // not a fast-forward means a user push came in between: that push is imported first, and the commit is made again on top of it.
  private async push(): Promise<Run> {
    const { sql, kv } = this.ctx.storage
    const connection = this.connection()
    if (!connection || kv.get(SYNCED_KEY) === undefined) {
      sql.exec('DELETE FROM pending')
      sql.exec('DELETE FROM extra_files')
      return 'done'
    }
    const { config, remote } = connection
    for (let attempt = 0; attempt < PUSH_ATTEMPTS; attempt++) {
      if (kv.get(INFLIGHT_KEY) !== undefined && await this.pull() === 'more')
        return 'more'
      const rows = sql.exec<PendingRow>('SELECT note_id, generation, force FROM pending ORDER BY generation LIMIT ?', NOTES_PER_COMMIT).toArray()
      const extras = sql.exec<ExtraRow>('SELECT path, blob_sha FROM extra_files ORDER BY path').toArray()
      if (rows.length === 0 && extras.length === 0)
        return 'done'
      if (!this.spend(PUSH_COST))
        return 'more'
      const pending: PendingNote[] = rows.map(row => ({ note_id: row.note_id, force: row.force === 1 }))
      const notes = new Map<string, MirrorNote>(rows.length === 0
        ? []
        : (await vaultStub(this.env, this.vault).exportNotes(rows.map(row => row.note_id))).map(note => [note.id, note]))
      const plan = planOutbound(pending, notes, this.files())
      const parent = kv.get<string>(SYNCED_KEY)!
      for (const note of plan.skipped)
        this.unreadPath(note, parent)
      const kept = this.keptFiles(plan.writes.map(write => write.path), extras)
      const paths = new Set([
        ...plan.writes.map(write => write.path),
        ...plan.deletes,
      ])
      const extraFiles = extras.filter(extra => !paths.has(extra.path))
      const deletes = [
        ...plan.deletes,
        ...extraFiles.filter(extra => extra.blob_sha === null).map(extra => extra.path),
      ]
      const token = plan.writes.length > 0 || kept.length > 0 || extraFiles.length > 0 || plan.deletes.length > 0
        ? await this.token(config, remote)
        : undefined
      const missing = token && deletes.length > 0
        ? await this.missingPaths(token, remote, parent, deletes)
        : new Set<string>()
      const files: CommitFile[] = [
        ...extraFiles.filter(extra => !missing.has(extra.path)).map(extra => ({ path: extra.path, sha: extra.blob_sha })),
        ...kept.map(file => ({ path: file.copy, sha: file.blob_sha })),
        ...plan.writes.map(({ path, content }) => ({ path, content })),
        ...plan.deletes.filter(path => !missing.has(path)).map(path => ({ path, sha: null })),
      ]
      const outbound: Outbound = {
        commit: parent,
        writes: await Promise.all(plan.writes.map(async write => ({
          note_id: write.note_id,
          path: write.path,
          version: write.version,
          blob_sha: await gitBlobSha(encoder.encode(write.content)),
        }))),
        deletes: plan.deletes,
        pending: rows.map(({ note_id, generation }) => ({ note_id, generation })),
        extras: extras.map(extra => extra.path),
        kept,
      }
      if (token && files.length > 0) {
        outbound.commit = await createCommit(token, remote, {
          parent,
          message: this.commitMessage(plan.writes.length, plan.deletes.length - plan.deletes.filter(path => missing.has(path)).length, [
            ...extras.flatMap(extra => extra.blob_sha === null
              ? []
              : [extra.path]),
            ...kept.map(file => file.copy),
          ]),
          files,
        })
        kv.put(INFLIGHT_KEY, outbound)
        if (await updateRef(token, remote, { sha: outbound.commit, create: false }) === 'not_fast_forward') {
          kv.delete(INFLIGHT_KEY)
          if (await this.pull() === 'more')
            return 'more'
          continue
        }
      }
      this.landed(outbound)
      return this.pendingCount() > 0
        ? 'more'
        : 'done'
    }
    throw new Error(`branch ${remote.branch} of ${remote.owner}/${remote.repo} moved during each of ${PUSH_ATTEMPTS} outbound commits; the next run tries again`)
  }

  // GitHub refuses a tree that deletes a path its base does not have (422 GitRPC::BadObjectState), so a sync state that lists
  // a file Git no longer has would fail every commit. The file is already gone, so the delete is dropped and its row is cleared.
  private async missingPaths(token: string, remote: SyncRemote, parent: string, deletes: readonly string[]): Promise<Set<string>> {
    const present = new Set((await readTree(token, remote, parent)).map(entry => entry.path))
    const missing = new Set(deletes.filter(path => !present.has(path)))
    if (missing.size > 0) {
      console.warn('git sync skipped deletes of files that Git does not have', {
        vault: this.vault,
        paths: [...missing],
      })
    }
    return missing
  }

  // The skipped files (see KeptFile) at the paths that the outbound commit writes.
  private keptFiles(paths: readonly string[], extras: readonly ExtraRow[]): (KeptFile & { blob_sha: string })[] {
    const skipped = new Map(this.ctx.storage.sql.exec<{ path: string, message: string, blob_sha: string }>(
      `SELECT path, message, blob_sha FROM issues WHERE reason IN ('invalid', 'too_large', 'tombstoned') AND blob_sha IS NOT NULL`,
    ).toArray().map(row => [row.path, row]))
    const taken = new Set(extras.map(extra => extra.path))
    return paths.flatMap((path) => {
      const issue = skipped.get(path)
      if (!issue)
        return []
      const copy = conflictCopyPath(path, new Date(), taken)
      taken.add(copy)
      return [
        {
          path,
          copy,
          blob_sha: issue.blob_sha,
          message: `Kioku skipped your file (${issue.message}) and then wrote its note over it; your file is saved as ${copy}.`,
        },
      ]
    })
  }

  private landed(outbound: Outbound): void {
    const { sql, kv } = this.ctx.storage
    this.ctx.storage.transactionSync(() => {
      for (const write of outbound.writes) {
        sql.exec('DELETE FROM files WHERE note_id = ?', write.note_id)
        sql.exec('INSERT OR REPLACE INTO files (path, note_id, version, blob_sha) VALUES (?, ?, ?, ?)', write.path, write.note_id, write.version, write.blob_sha)
      }
      for (const path of outbound.deletes)
        sql.exec('DELETE FROM files WHERE path = ?', path)
      for (const row of outbound.pending)
        sql.exec('DELETE FROM pending WHERE note_id = ? AND generation = ?', row.note_id, row.generation)
      for (const path of outbound.extras)
        sql.exec('DELETE FROM extra_files WHERE path = ?', path)
      for (const file of outbound.kept)
        sql.exec(`UPDATE issues SET reason = 'conflict', message = ?, blob_sha = NULL WHERE path = ?`, file.message, file.path)
      kv.put(SYNCED_KEY, outbound.commit)
      kv.delete(INFLIGHT_KEY)
    })
  }

  private unreadPath(note: OutboundPlan['skipped'][number], commit: string): void {
    this.issue({ path: note.path, reason: 'invalid', message: `note ${note.note_id} has a path that Git sync does not read back (README.md, a name that starts with a dot, or a conflict copy), so Kioku does not write it to Git. Move the note to another path.` }, commit, null)
  }

  private commitMessage(writes: number, deletes: number, copies: readonly string[]): string {
    const counts = [
      writes > 0 && `write ${writes}`,
      deletes > 0 && `remove ${deletes}`,
    ].filter(Boolean).join(', ')
    return [
      `Sync Kioku vault ${this.vault}${counts && `: ${counts} note files`}`,
      ...(copies.length > 0
        ? ['', `Conflict copies: ${copies.join(', ')}`]
        : []),
    ].join('\n')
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
