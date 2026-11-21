import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'

beforeEach(async () => {
  await runInDurableObject(env.DAILY_LIMITS.getByName('global'), async (_instance, state) => {
    await state.storage.deleteAll()
  })
})
