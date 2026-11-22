import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'
import { fakeGitHub } from './github'

beforeEach(async () => {
  await fakeGitHub().reset()
  await (env.VECTORIZE as unknown as { resetForTests: () => Promise<void> }).resetForTests()
  await runInDurableObject(env.DAILY_LIMITS.getByName('global'), async (_instance, state) => {
    await state.storage.deleteAll()
  })
})
