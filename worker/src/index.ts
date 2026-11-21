import type { AuthBindings } from './auth/routes'
import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { parsePublicOrigin } from './auth/config'
import { authRoutes } from './auth/routes'
import { memoryScopes } from './auth/scopes'
import { mcpApiHandler } from './mcp/handler'
import { resolvePersonalAccessToken, withPersonalAccessTokenAuth } from './tokens/resolve'
import { tokenRoutes } from './tokens/routes'

export { VaultDurableObject } from './vault'

const publicOrigin = parsePublicOrigin(env.PUBLIC_ORIGIN)
const resource = `${publicOrigin}/mcp`

const app = new Hono<{ Bindings: AuthBindings }>()
app.get('/api/health', c => c.json({ ok: true }))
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
  async queue(batch) {
    batch.ackAll()
  },
} satisfies ExportedHandler<Env>
