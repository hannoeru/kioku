import type { NightlySchedule } from '../ops/schedule'
import { z } from 'zod'
import { dueDate, nextRun } from '../ops/schedule'

const retentionChoices = [7, 30, 90, 365] as const
const DEFAULT_RETENTION_DAYS = 30
// null keeps every snapshot.
export const snapshotRetentionSchema = z.literal(retentionChoices).nullable()
export type SnapshotRetention = z.output<typeof snapshotRetentionSchema>

// https://docs.github.com/en/repositories/creating-and-managing-repositories/repository-limits: an owner has at most 39
// characters (letters, digits, hyphens), a repository name at most 100 (letters, digits, '.', '-', '_').
const githubRepositorySchema = z.string().regex(
  /^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/i,
  'Write the repository as <owner>/<name>, for example octocat/kioku-backup.',
)

// The rules of git check-ref-format for one branch name.
const githubBranchSchema = z.string().max(255).regex(
  // eslint-disable-next-line no-control-regex -- git refuses control characters in a ref name
  /^(?!\/|-|.*(?:\/\/|\.\.|@\{|\/\.|\.lock\/|\/$|\.lock$|\.$))[^\s~^:?*[\\\u0000-\u001F\u007F]+$/,
  'This is not a valid branch name.',
)

export const githubTargetSchema = z.strictObject({
  repository: githubRepositorySchema,
  branch: githubBranchSchema,
})
export type GithubTarget = z.output<typeof githubTargetSchema>

// The local time of the nightly run, in quarter hours, because the cron trigger fires every 15 minutes.
export const backupTimeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):(?:00|15|30|45)$/, 'Give the backup time as HH:MM in steps of 15 minutes, for example 03:00.')

function canonicalTimeZone(name: string): string | null {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone
  }
  catch {
    return null
  }
}

// An IANA time zone name, such as Asia/Tokyo, in the form that Intl gives back.
export const timeZoneSchema = z.string().max(64).transform((name, context) => {
  const zone = canonicalTimeZone(name)
  if (zone === null) {
    context.addIssue({ code: 'custom', message: `${JSON.stringify(name)} is not an IANA time zone name, such as Asia/Tokyo.` })
    return z.NEVER
  }
  return zone
})

const DEFAULT_BACKUP_TIME = '03:00'
const DEFAULT_TIME_ZONE = 'Asia/Tokyo'

export interface BackupSettings extends NightlySchedule {
  snapshot_retention_days: SnapshotRetention
  github: GithubTarget | null
}

export const backupSettingsPatchSchema = z.strictObject({
  snapshot_retention_days: snapshotRetentionSchema.optional(),
  github: githubTargetSchema.nullable().optional(),
  backup_time: backupTimeSchema.optional(),
  time_zone: timeZoneSchema.optional(),
})
export type BackupSettingsPatch = z.input<typeof backupSettingsPatchSchema>

export const githubBackupRunSchema = z.strictObject({
  finished_at: z.iso.datetime(),
  result: z.enum(['committed', 'unchanged', 'failed']),
  commit_url: z.url().nullable(),
  changed_files: z.int().nonnegative(),
  error: z.string().nullable(),
})
export type GithubBackupRun = z.output<typeof githubBackupRunSchema>

export interface GithubBackupStatus {
  running_since: string | null
  last_run: GithubBackupRun | null
  last_commit: { at: string, url: string } | null
}

export type GithubBackupStart
  = | { status: 'started', lease: string, target: GithubTarget }
    | { status: 'running', running_since: string }
    | { status: 'no_target' }

interface Lock {
  lease: string
  since: string
}

const LOCK_KEY = 'backup:github_lock'
const LAST_RUN_KEY = 'backup:github_last_run'
const LAST_COMMIT_KEY = 'backup:github_last_commit'
// The local date (YYYY-MM-DD) of the last nightly run. A run claims it before it starts.
const NIGHTLY_DATE_KEY = 'backup:nightly_date'
// A run that crashed without finishing leaves its lock; after this time the next run takes it.
const LOCK_TTL_MS = 15 * 60_000

interface SettingsRow extends Record<string, SqlStorageValue> {
  snapshot_retention_days: number | null
  github_repository: string | null
  github_branch: string | null
  backup_time: string | null
  time_zone: string | null
}

export class BackupState {
  constructor(private readonly storage: DurableObjectStorage) {}

  settings(): BackupSettings {
    const row = this.storage.sql.exec<SettingsRow>(
      'SELECT snapshot_retention_days, github_repository, github_branch, backup_time, time_zone FROM settings WHERE id = 1',
    ).toArray()[0]
    if (!row) {
      return {
        snapshot_retention_days: DEFAULT_RETENTION_DAYS,
        github: null,
        backup_time: DEFAULT_BACKUP_TIME,
        time_zone: DEFAULT_TIME_ZONE,
      }
    }
    return {
      snapshot_retention_days: snapshotRetentionSchema.parse(row.snapshot_retention_days),
      github: row.github_repository === null || row.github_branch === null
        ? null
        : { repository: row.github_repository, branch: row.github_branch },
      backup_time: row.backup_time ?? DEFAULT_BACKUP_TIME,
      time_zone: row.time_zone ?? DEFAULT_TIME_ZONE,
    }
  }

  update(patch: z.output<typeof backupSettingsPatchSchema>): BackupSettings {
    const current = this.settings()
    const next: BackupSettings = {
      snapshot_retention_days: patch.snapshot_retention_days === undefined
        ? current.snapshot_retention_days
        : patch.snapshot_retention_days,
      github: patch.github === undefined
        ? current.github
        : patch.github,
      backup_time: patch.backup_time ?? current.backup_time,
      time_zone: patch.time_zone ?? current.time_zone,
    }
    this.storage.transactionSync(() => {
      this.storage.sql.exec(
        `INSERT INTO settings (id, snapshot_retention_days, github_repository, github_branch, backup_time, time_zone) VALUES (1, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET snapshot_retention_days = excluded.snapshot_retention_days,
           github_repository = excluded.github_repository, github_branch = excluded.github_branch,
           backup_time = excluded.backup_time, time_zone = excluded.time_zone`,
        next.snapshot_retention_days,
        next.github?.repository ?? null,
        next.github?.branch ?? null,
        next.backup_time,
        next.time_zone,
      )
      if (current.github?.repository !== next.github?.repository || current.github?.branch !== next.github?.branch) {
        this.storage.kv.delete(LAST_RUN_KEY)
        this.storage.kv.delete(LAST_COMMIT_KEY)
      }
    })
    return next
  }

  // Synchronous, so two ticks that call it at the same time cannot both get a date.
  claimNightly(at: number): string | null {
    const date = dueDate(at, this.settings(), this.storage.kv.get<string>(NIGHTLY_DATE_KEY) ?? null)
    if (date !== null)
      this.storage.kv.put(NIGHTLY_DATE_KEY, date)
    return date
  }

  nextNightlyRun(now: number): Date {
    return nextRun(now, this.settings(), this.storage.kv.get<string>(NIGHTLY_DATE_KEY) ?? null)
  }

  private lock(now: number): Lock | null {
    const lock = this.storage.kv.get<Lock>(LOCK_KEY)
    return lock && Date.parse(lock.since) + LOCK_TTL_MS > now
      ? lock
      : null
  }

  githubStatus(now = Date.now()): GithubBackupStatus {
    return {
      running_since: this.lock(now)?.since ?? null,
      last_run: this.storage.kv.get<GithubBackupRun>(LAST_RUN_KEY) ?? null,
      last_commit: this.storage.kv.get<{ at: string, url: string }>(LAST_COMMIT_KEY) ?? null,
    }
  }

  startGithub(now = Date.now()): GithubBackupStart {
    const target = this.settings().github
    if (!target)
      return { status: 'no_target' }
    const held = this.lock(now)
    if (held)
      return { status: 'running', running_since: held.since }
    const lock: Lock = {
      lease: crypto.randomUUID(),
      since: new Date(now).toISOString(),
    }
    this.storage.kv.put(LOCK_KEY, lock)
    return { status: 'started', lease: lock.lease, target }
  }

  // A lease that is no longer the lock (it expired and another run took it) records nothing.
  finishGithub(lease: string, run: GithubBackupRun): boolean {
    const lock = this.storage.kv.get<Lock>(LOCK_KEY)
    if (lock?.lease !== lease)
      return false
    this.storage.transactionSync(() => {
      this.storage.kv.put(LAST_RUN_KEY, githubBackupRunSchema.parse(run))
      if (run.commit_url !== null)
        this.storage.kv.put(LAST_COMMIT_KEY, { at: run.finished_at, url: run.commit_url })
      this.storage.kv.delete(LOCK_KEY)
    })
    return true
  }
}
