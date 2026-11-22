import { sha256Hex } from './crypto'

const kvPrefix = 'kioku-revoked-client:'

async function keyFor(clientId: string): Promise<string> {
  return kvPrefix + await sha256Hex(clientId)
}

export async function markClientRevoked(kv: KVNamespace, clientId: string): Promise<void> {
  await kv.put(await keyFor(clientId), JSON.stringify({
    clientId,
    revokedAt: Math.floor(Date.now() / 1000),
  }))
}

export async function isClientRevoked(kv: KVNamespace, clientId: string): Promise<boolean> {
  return await kv.get(await keyFor(clientId)) !== null
}

export async function clearClientRevoked(kv: KVNamespace, clientId: string): Promise<void> {
  await kv.delete(await keyFor(clientId))
}
