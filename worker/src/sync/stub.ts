import type { GitSync } from './durable-object'
import { VAULT_NAME } from '../vault/stub'

export function gitSyncStub(env: Env, vault: string): DurableObjectStub<GitSync> {
  if (!VAULT_NAME.test(vault))
    throw new Error(`invalid vault name ${JSON.stringify(vault)}: use ${VAULT_NAME.source}`)
  return env.GIT_SYNC.getByName(vault, { locationHint: 'apac' })
}
