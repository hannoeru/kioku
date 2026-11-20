import { Hono } from 'hono'

export { VaultDurableObject } from './vault'

const app = new Hono<{ Bindings: Env }>()

app.get('/api/health', c => c.json({ ok: true }))

export default {
  fetch: app.fetch,
  async queue(batch) {
    batch.ackAll()
  },
} satisfies ExportedHandler<Env>
