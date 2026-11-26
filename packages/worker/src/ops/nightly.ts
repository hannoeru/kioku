import { reconcileVault } from './reconcile'
import { writeSnapshot } from './snapshot'

const steps = {
  snapshot: writeSnapshot,
  reconcile: reconcileVault,
}

export async function runNightly(env: Env, vaults: readonly string[], scheduledTime: Date): Promise<void> {
  const failures: unknown[] = []
  for (const vault of vaults) {
    for (const [step, run] of Object.entries(steps)) {
      try {
        await run(env, vault, scheduledTime)
      }
      catch (error) {
        console.error(`nightly ${step} failed`, { vault, error })
        failures.push(error)
      }
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, `${failures.length} nightly step(s) failed; see the log for each vault`)
}
