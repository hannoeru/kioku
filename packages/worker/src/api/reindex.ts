import type { AuthBindings } from '../auth/routes'
import { Hono } from 'hono'
import { vaultStub } from '../vault/stub'
import { authenticatePat, noStore, refuseScope } from './pat'

export function reindexRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.post('/api/reindex', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    const refused = refuseScope(access.record, 'memory:admin')
    if (refused)
      return refused
    const { enqueued } = await vaultStub(c.env).reindex()
    return c.json({ enqueued }, 200, noStore)
  })

  return app
}
