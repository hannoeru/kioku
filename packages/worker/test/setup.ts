import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { beforeEach } from 'vitest'
import { FIRST_VAULT, vaultRegistry } from '../src/vault/registry'
import { fakeGitHub } from './github'

beforeEach(async () => {
  await fakeGitHub().reset()
  await (env.VECTORIZE as unknown as { resetForTests: () => Promise<void> }).resetForTests()
  await runInDurableObject(env.DAILY_LIMITS.getByName('global'), async (_instance, state) => {
    await state.storage.deleteAll()
  })
  await runInDurableObject(vaultRegistry(env), (_instance, state) => {
    state.storage.sql.exec(`DELETE FROM vaults WHERE name != ?`, FIRST_VAULT)
    state.storage.sql.exec(`UPDATE vaults SET is_default = 1`)
  })
})
