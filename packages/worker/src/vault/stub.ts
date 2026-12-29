import type { VaultDurableObject } from '../vault'

/** The storage name of the live vault data: a Durable Object with another name is an empty vault. https://developers.cloudflare.com/durable-objects/api/namespace/#getbyname */
const VAULT_STORAGE_NAME = 'personal'

export function vaultStub(env: Env): DurableObjectStub<VaultDurableObject> {
  return env.VAULT.getByName(VAULT_STORAGE_NAME, { locationHint: 'apac' })
}
