import type { VaultInfo } from '../vault/registry'
import type { HealthResponse } from './v1/contract'
import { registeredVaults } from '../vault/registry'
import { vaultStub } from '../vault/stub'

export interface PublicHealth {
  ok: boolean
  trigram: boolean
  vaults: number
}

export async function vaultsHealth(env: Env, registered: VaultInfo[]): Promise<HealthResponse> {
  const vaults = await Promise.all(registered.map(async ({ name, default: isDefault }) => ({
    name,
    default: isDefault,
    ...await vaultStub(env, name).health(),
  })))
  return {
    ok: vaults.every(vault => vault.fts && vault.trigram),
    vaults,
  }
}

export async function publicHealth(env: Env): Promise<PublicHealth> {
  const { ok, vaults } = await vaultsHealth(env, await registeredVaults(env))
  return {
    ok,
    trigram: vaults.every(vault => vault.trigram),
    vaults: vaults.length,
  }
}
