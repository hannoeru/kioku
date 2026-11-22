import { syncRemote } from '../sync/config'
import { gitSyncStub } from '../sync/stub'
import { reconcileVault } from './reconcile'
import { writeSnapshot } from './snapshot'

const steps = {
  snapshot: (env: Env, vault: string, scheduledTime: Date) => writeSnapshot(env, vault, scheduledTime),
  reconcile: (env: Env, vault: string) => reconcileVault(env, vault),
  // Catch-up for a lost webhook or a failed run: inbound when the branch head is not the synced commit, then outbound.
  sync: async (env: Env, vault: string) => {
    if (syncRemote(env, vault))
      await gitSyncStub(env, vault).run()
  },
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
