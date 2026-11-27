import type { OAuthResourceAuth, OAuthResourceContext } from '@cloudflare/workers-oauth-provider'
import type { AuthProps } from '../auth/props'
import { insufficientScope } from '@cloudflare/workers-oauth-provider'
import { createMcpHandler } from 'agents/mcp/server'
import { env as workerEnv } from 'cloudflare:workers'
import { parseSignInConfig } from '../auth/config'
import { defaultScopes, hasScopes } from '../auth/scopes'
import { serverInstructions } from './instructions'
import { createKiokuServer } from './server'
import { vaultOverviews } from './status'

// The requests whose result carries the server instructions: initialize (2025 protocol) and server/discover (2026 protocol).
const instructionMethods = new Set(['initialize', 'server/discover'])

async function wantsInstructions(request: Request): Promise<boolean> {
  if (request.method !== 'POST')
    return false
  try {
    const { method } = await request.clone().json<{ method?: unknown }>()
    return typeof method === 'string' && instructionMethods.has(method)
  }
  catch {
    return false
  }
}

// A failed registry or vault call must not stop the connection, so the client then gets the protocol without the vault lines.
async function connectionInstructions(vaults: readonly string[]): Promise<string> {
  try {
    return serverInstructions(await vaultOverviews(workerEnv, vaults))
  }
  catch (error) {
    console.error('server instructions without vault lines: the vault overview failed', { vaults, error })
    return serverInstructions([])
  }
}

export function mcpApiHandler(publicOrigin: string) {
  const options = {
    route: '/mcp',
    allowedHostnames: [new URL(publicOrigin).hostname],
  }

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const { auth, props } = ctx as OAuthResourceContext<AuthProps>
      if (!parseSignInConfig(env).allowedGithubIds.has(props.githubId))
        return invalidToken(auth)
      if (!hasScopes(auth.scope, ['memory:read']))
        return insufficientScope(auth, ['memory:read'])
      const instructions = await wantsInstructions(request)
        ? await connectionInstructions(props.vaults)
        : undefined
      return createMcpHandler(context => createKiokuServer(context, instructions), options)(request, env, ctx)
    },
  }
}

// The same challenge that workers-oauth-provider sends for an unknown token, so clients start a new sign-in.
function invalidToken(auth: OAuthResourceAuth): Response {
  const resource = new URL(auth.audience)
  const metadata = `${resource.origin}/.well-known/oauth-protected-resource${resource.pathname}`
  return Response.json({ error: 'invalid_token', error_description: 'Invalid access token' }, {
    status: 401,
    headers: {
      'Cache-Control': 'no-store',
      'Pragma': 'no-cache',
      'WWW-Authenticate': `Bearer realm="OAuth", resource_metadata="${metadata}", error="invalid_token", scope="${defaultScopes.join(' ')}"`,
    },
  })
}
