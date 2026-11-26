import type { AuthProps } from './auth/props'
import type { AuthBindings } from './auth/routes'
import { OAuthError, OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { env } from 'cloudflare:workers'
import { Hono } from 'hono'
import { collectionRoutes } from './api/collections'
import { contextRoutes } from './api/context'
import { exportRoutes } from './api/export'
import { importRoutes } from './api/import'
import { reindexRoutes } from './api/reindex'
import { API_BASE } from './api/v1/contract'
import { apiV1Routes } from './api/v1/routes'
import { parsePublicOrigin, parseSignInConfig } from './auth/config'
import { recoverRoutes } from './auth/recover'
import { authRoutes } from './auth/routes'
import { defaultScopes, memoryScopes } from './auth/scopes'
import { burstLimit } from './limits/burst'
import { registrationCap, signInCap } from './limits/daily'
import { mcpApiHandler } from './mcp/handler'
import { syncRoutes } from './sync/routes'
import { resolvePersonalAccessToken, withPersonalAccessTokenAuth } from './tokens/resolve'
import { registeredVaults, vaultNames } from './vault/registry'
import { vaultStub } from './vault/stub'

export { DailyLimits } from './limits/daily'
export { GitSync } from './sync/durable-object'
export { VaultDurableObject } from './vault'
export { VaultRegistry } from './vault/registry'

const publicOrigin = parsePublicOrigin(env.PUBLIC_ORIGIN)
const resource = `${publicOrigin}/mcp`

const app = new Hono<{ Bindings: AuthBindings }>()
app.get('/api/health', async (c) => {
  const vaults = await Promise.all((await registeredVaults(c.env)).map(async ({ name, default: isDefault }) => ({
    name,
    default: isDefault,
    ...await vaultStub(c.env, name).health(),
  })))
  return c.json({
    ok: vaults.every(vault => vault.fts && vault.trigram),
    vaults,
  })
})
app.use('/authorize', signInCap)
app.use('/login', signInCap)
app.route('/', authRoutes(publicOrigin))
app.route('/', recoverRoutes(publicOrigin))
app.route('/', exportRoutes())
app.route('/', importRoutes())
app.route('/', collectionRoutes())
app.route('/', reindexRoutes())
app.route('/', syncRoutes())
app.route(API_BASE, apiV1Routes(publicOrigin))

const oauthProvider = new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: withPersonalAccessTokenAuth(mcpApiHandler(publicOrigin)),
  defaultHandler: {
    fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientRegistrationCallback: () => registrationCap(env),
  tokenExchangeCallback: ({ props, env }) => {
    if (!parseSignInConfig(env).allowedGithubIds.has((props as AuthProps).githubId))
      throw new OAuthError('invalid_grant', { description: 'This GitHub account may no longer use this server.' })
  },
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: [...memoryScopes],
  requiredScopes: [...defaultScopes],
  resolveExternalToken: resolvePersonalAccessToken(resource),
  resourceMetadata: {
    resource,
    authorization_servers: [publicOrigin],
    bearer_methods_supported: ['header'],
    resource_name: 'Kioku',
  },
})
app.route('/', contextRoutes(publicOrigin, oauthProvider))

export default {
  async fetch(request, env, ctx) {
    return await burstLimit(request, env) ?? oauthProvider.fetch(request, env, ctx)
  },
  async queue(batch, env) {
    const { handleIndexBatch, indexerDeps } = await import('./indexer/consumer')
    await handleIndexBatch(batch, indexerDeps(env))
  },
  async scheduled(controller, env) {
    const { runNightly } = await import('./ops/nightly')
    await runNightly(env, vaultNames(await registeredVaults(env)), new Date(controller.scheduledTime))
  },
} satisfies ExportedHandler<Env>
