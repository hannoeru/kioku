import type { ApiError } from '../api/v1/contract'
import type { AuthBindings } from '../auth/routes'
import { Hono } from 'hono'
import { z } from 'zod'
import { authenticatePat, noStore, plainText } from '../api/pat'
import { hasScopes } from '../auth/scopes'
import { registeredVaults, vaultNames } from '../vault/registry'
import { remoteName, syncConfig } from './config'
import { appSlug, GitHubError, verifyWebhookSignature } from './github'
import { gitSyncStub } from './stub'

export const WEBHOOK_PATH = '/api/sync/github'

// https://docs.github.com/en/webhooks/webhook-events-and-payloads#push
const pushSchema = z.object({
  ref: z.string(),
  after: z.string().regex(/^[0-9a-f]{40}$/u),
  deleted: z.boolean(),
  repository: z.object({
    full_name: z.string(),
  }),
  sender: z.object({
    login: z.string(),
    type: z.string(),
  }),
})

// GET /api/sync: app is null while the GITHUB_SYNC_* secrets are missing; remotes maps each vault to "<owner>/<repo>@<branch>".
export interface SyncSetup {
  app: { id: number, slug: string } | null
  remotes: Record<string, string>
}

const seedQuerySchema = z.object({
  vault: z.string().optional(),
})

function accepted(ignored?: string): Response {
  return Response.json(ignored === undefined
    ? { accepted: true }
    : { accepted: false, ignored }, { status: 202, headers: noStore })
}

export function syncRoutes() {
  const app = new Hono<{ Bindings: AuthBindings }>()

  // GitHub needs an answer within 10 seconds, so the route only checks the delivery and wakes the vault's GitSync object.
  app.post(WEBHOOK_PATH, async (c) => {
    const config = syncConfig(c.env)
    if (!config)
      return c.text('Git sync is off.', 404, noStore)
    const body = await c.req.arrayBuffer()
    if (!await verifyWebhookSignature(config.webhookSecret, body, c.req.header('X-Hub-Signature-256') ?? null))
      return plainText('The X-Hub-Signature-256 signature does not match.', 401)
    const event = c.req.header('X-GitHub-Event')
    if (event === 'ping')
      return c.body(null, 204)
    if (event !== 'push')
      return accepted(`event ${event ?? 'none'}`)
    let payload: unknown
    try {
      payload = JSON.parse(new TextDecoder().decode(body))
    }
    catch {
      return plainText('The body is not JSON.', 400)
    }
    const push = pushSchema.safeParse(payload)
    if (!push.success)
      return plainText(`The body is not a push event: ${z.prettifyError(push.error)}`, 400)
    const { ref, after, deleted, repository, sender } = push.data
    const remote = config.remotes.find(entry => `${entry.owner}/${entry.repo}`.toLowerCase() === repository.full_name.toLowerCase())
    if (!remote)
      return accepted(`repository ${repository.full_name} is not in GITHUB_SYNC_REPOS`)
    if (ref !== `refs/heads/${remote.branch}` || deleted)
      return accepted(`ref ${ref} is not the synced branch`)
    // A quick filter for the App's own commits: correctness comes from the blob SHAs in the sync state, so a failed slug
    // lookup only wakes the object.
    if (sender.type === 'Bot' && sender.login === `${await appSlug(config.app).catch(() => null)}[bot]`)
      return accepted('push by the sync App')
    if (!vaultNames(await registeredVaults(c.env)).includes(remote.vault))
      return accepted(`vault ${remote.vault} is not registered`)
    await gitSyncStub(c.env, remote.vault).notify(after)
    return accepted()
  })

  app.get('/api/sync', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    if (!hasScopes(access.record.scopes, ['memory:admin']))
      return plainText('This token does not have the memory:admin scope.', 403)
    const config = syncConfig(c.env)
    if (!config)
      return c.json({ app: null, remotes: {} } satisfies SyncSetup, 200, noStore)
    let slug: string
    try {
      slug = await appSlug(config.app)
    }
    catch (error) {
      if (!(error instanceof GitHubError))
        throw error
      return c.json({ error: 'conflict', message: `GitHub refused the sync App credentials: ${error.message}` } satisfies ApiError, 409, noStore)
    }
    return c.json({
      app: {
        id: Number(config.app.appId),
        slug,
      },
      remotes: Object.fromEntries(config.remotes.map(remote => [
        remote.vault,
        remoteName(remote),
      ])),
    } satisfies SyncSetup, 200, noStore)
  })

  app.post('/api/sync/seed', async (c) => {
    const access = await authenticatePat(c.env, c.req.header('Authorization'))
    if (access instanceof Response)
      return access
    const query = seedQuerySchema.safeParse(c.req.query())
    if (!query.success)
      return plainText(`Bad query: ${z.prettifyError(query.error)}`, 400)
    const { record } = access
    const vault = query.data.vault ?? record.vaults[0]!
    if (!hasScopes(record.scopes, ['memory:admin']))
      return plainText('This token does not have the memory:admin scope.', 403)
    if (!record.vaults.includes(vault))
      return plainText(`Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)
    const result = await gitSyncStub(c.env, vault).seed()
    return 'commit' in result
      ? c.json({ vault, ...result }, 200, noStore)
      : c.json({ error: 'conflict', ...result } satisfies ApiError & { status: string }, 409, noStore)
  })

  return app
}
