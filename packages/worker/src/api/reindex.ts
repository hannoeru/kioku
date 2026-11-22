import type { AuthBindings } from '../auth/routes'
import { Hono } from 'hono'
import { hasScopes } from '../auth/scopes'
import { vaultStub } from '../vault/stub'
import { authenticatePat, noStore, plainText } from './pat'

export function reindexRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.post('/api/reindex', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    const { record } = access
    const vault = c.req.query('vault') ?? record.vaults[0]!
    if (!hasScopes(record.scopes, ['memory:admin']))
      return plainText('This token does not have the memory:admin scope.', 403)
    if (!record.vaults.includes(vault))
      return plainText(`Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)
    const { enqueued } = await vaultStub(c.env, vault).reindex()
    return c.json({ vault, enqueued }, 200, noStore)
  })

  return app
}
