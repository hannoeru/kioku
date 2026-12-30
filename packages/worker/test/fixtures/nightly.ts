import { createScheduledController } from 'cloudflare:test'
import worker from '../../src/index'
import { firstRunFrom } from '../../src/ops/schedule'
import { openVault } from './vault'

export async function nightlyTick(env: Env, after = Date.now()): Promise<void> {
  const scheduledTime = firstRunFrom(after, await openVault().backupSettings())
  await worker.scheduled(createScheduledController({ scheduledTime, cron: '*/15 * * * *' }), env)
}
