import type { AuthBindings } from './auth/routes'
import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { parsePublicOrigin } from './auth/config'
import { defaultVaults } from './auth/props'
import { authRoutes } from './auth/routes'
import { memoryScopes } from './auth/scopes'
import { mcpApiHandler } from './mcp/handler'
import { resolvePersonalAccessToken, withPersonalAccessTokenAuth } from './tokens/resolve'
import { tokenRoutes } from './tokens/routes'
import { vaultStub } from './vault/stub'

export { VaultDurableObject } from './vault'

const publicOrigin = parsePublicOrigin(env.PUBLIC_ORIGIN)
const resource = `${publicOrigin}/mcp`

const app = new Hono<{ Bindings: AuthBindings }>()
app.get('/api/health', async (c) => {
  const vault = await vaultStub(c.env, defaultVaults[0]!).health()
  return c.json({ ok: vault.fts && vault.trigram, vault })
})
app.route('/', authRoutes(publicOrigin))
app.route('/', tokenRoutes(publicOrigin))

const oauthProvider = new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: withPersonalAccessTokenAuth(mcpApiHandler(publicOrigin)),
  defaultHandler: {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: [...memoryScopes],
  requiredScopes: ['memory:read'],
  resolveExternalToken: resolvePersonalAccessToken(resource),
  resourceMetadata: {
    resource,
    authorization_servers: [publicOrigin],
    bearer_methods_supported: ['header'],
    resource_name: 'Kioku',
  },
})

export default {
  fetch(request, env, ctx) {
    return oauthProvider.fetch(request, env, ctx)
  },
  async queue(batch, env) {
    // The Markdown parser loads only for queue batches, so it stays off the request path.
    const { handleIndexBatch } = await import('./indexer/consumer')
    await handleIndexBatch(batch, {
      bucket: env.MIRROR,
      loadNote: (vault, id) => vaultStub(env, vault).exportNote(id),
      applyDerived: async (vault, input) => {
        await vaultStub(env, vault).applyDerived(input)
      },
    })
  },
} satisfies ExportedHandler<Env>
