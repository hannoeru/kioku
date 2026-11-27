import { runGithubBackup } from '../backup/run'
import { vaultStub } from '../vault/stub'
import { reconcileVault } from './reconcile'
import { pruneSnapshots, writeNightlySnapshot } from './snapshot'

async function githubBackup(env: Env): Promise<void> {
  const outcome = await runGithubBackup(env)
  if (outcome.status === 'finished' && outcome.run.result === 'failed')
    throw new Error(`GitHub backup failed: ${outcome.run.error}`)
}

// `date` is the local date that the vault gave to this run (claimNightly).
export async function runNightly(env: Env, at: Date, date: string): Promise<void> {
  const steps = {
    snapshot: () => writeNightlySnapshot(env, date),
    retention: () => pruneSnapshots(env, at),
    github_backup: () => githubBackup(env),
    reconcile: () => reconcileVault(env),
  }
  const failures: unknown[] = []
  for (const [step, run] of Object.entries(steps)) {
    try {
      await run()
    }
    catch (error) {
      console.error(`nightly ${step} failed`, { error })
      failures.push(error)
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, `${failures.length} nightly step(s) failed; see the log`)
}

// One cron tick. The vault claims the local date of the run before it starts, so a second tick, or a retry, on that date does nothing.
export async function nightlyTick(env: Env, at: Date): Promise<void> {
  const date = await vaultStub(env).claimNightly(at.getTime())
  if (date !== null)
    await runNightly(env, at, date)
}
