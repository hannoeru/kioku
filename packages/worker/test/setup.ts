import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'
import { emptyVault } from './fixtures/vault'

async function emptyMirror(): Promise<void> {
  let listed = await env.MIRROR.list()
  while (listed.objects.length > 0) {
    await env.MIRROR.delete(listed.objects.map(object => object.key))
    listed = await env.MIRROR.list()
  }
}

/** Storage is isolated per test file, not per test, so each test starts with an empty vault and mirror. https://github.com/hannoeru/kioku/blob/main/packages/worker/vitest.config.ts */
beforeEach(async () => {
  await runInDurableObject(env.DAILY_LIMITS.getByName('global'), async (_instance, state) => {
    await state.storage.deleteAll()
  })
  await emptyVault()
  await emptyMirror()
})
