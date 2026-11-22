import type { VaultDurableObject } from '../vault'

export const VAULT_NAME = /^[a-z][a-z0-9-]{0,31}$/u

export function vaultStub(env: Env, name: string): DurableObjectStub<VaultDurableObject> {
  if (!VAULT_NAME.test(name))
    throw new Error(`invalid vault name ${JSON.stringify(name)}: use ${VAULT_NAME.source}`)
  return env.VAULT.getByName(name, { locationHint: 'apac' })
}
