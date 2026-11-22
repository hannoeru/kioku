import type { DriftReport } from './contract'
import { vaultStub } from '../../vault/stub'

export async function driftResponse(env: Env, vault: string): Promise<Response> {
  return Response.json(await vaultStub(env, vault).drift() satisfies DriftReport)
}
