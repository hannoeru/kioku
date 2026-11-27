import { createScheduledController } from 'cloudflare:test'
import worker from '../../src/index'
import { firstRunFrom } from '../../src/ops/schedule'
import { openVault } from './vault'

// The cron tick of the first nightly run at or after `after`, with the backup time and zone of the vault.
export async function nightlyTick(env: Env, after = Date.now()): Promise<void> {
  const scheduledTime = firstRunFrom(after, await openVault().backupSettings())
  await worker.scheduled(createScheduledController({ scheduledTime, cron: '*/15 * * * *' }), env)
}
