import { runGithubBackup } from '../backup/run'
import { reconcileVault } from './reconcile'
import { pruneSnapshots, writeNightlySnapshot } from './snapshot'

async function githubBackup(env: Env): Promise<void> {
  const outcome = await runGithubBackup(env)
  if (outcome.status === 'finished' && outcome.run.result === 'failed')
    throw new Error(`GitHub backup failed: ${outcome.run.error}`)
}

const steps = {
  snapshot: writeNightlySnapshot,
  retention: pruneSnapshots,
  github_backup: githubBackup,
  reconcile: reconcileVault,
}

export async function runNightly(env: Env, scheduledTime: Date): Promise<void> {
  const failures: unknown[] = []
  for (const [step, run] of Object.entries(steps)) {
    try {
      await run(env, scheduledTime)
    }
    catch (error) {
      console.error(`nightly ${step} failed`, { error })
      failures.push(error)
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, `${failures.length} nightly step(s) failed; see the log`)
}
