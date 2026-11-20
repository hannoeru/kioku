import { DurableObject } from 'cloudflare:workers'
import { Hono } from 'hono'

const app = new Hono<{ Bindings: Env }>()

app.get('/api/health', c => c.json({ ok: true }))

export class VaultDurableObject extends DurableObject<Env> {}

export default {
  fetch: app.fetch,
  async queue(batch) {
    batch.ackAll()
  },
} satisfies ExportedHandler<Env>
