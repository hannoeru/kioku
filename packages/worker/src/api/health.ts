import type { HealthResponse } from './v1/contract'
import { vaultStub } from '../vault/stub'

export interface PublicHealth {
  ok: boolean
  trigram: boolean
}

export async function vaultHealth(env: Env): Promise<HealthResponse> {
  const health = await vaultStub(env).health()
  return {
    ok: health.fts && health.trigram,
    ...health,
  }
}

export async function publicHealth(env: Env): Promise<PublicHealth> {
  const { ok, trigram } = await vaultHealth(env)
  return { ok, trigram }
}
