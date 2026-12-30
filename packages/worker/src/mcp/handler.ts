import type { OAuthResourceAuth, OAuthResourceContext } from '@cloudflare/workers-oauth-provider'
import type { AuthProps } from '../auth/props'
import { insufficientScope } from '@cloudflare/workers-oauth-provider'
import { createMcpHandler, hostHeaderValidationResponse, localhostAllowedOrigins, originValidationResponse } from '@modelcontextprotocol/server'
import { env as workerEnv } from 'cloudflare:workers'
import { parseSignInConfig } from '../auth/config'
import { defaultScopes, hasScopes } from '../auth/scopes'
import { vaultStub } from '../vault/stub'
import { callerFrom } from './access'
import { serverInstructions } from './instructions'
import { createKiokuServer } from './server'

/** The requests whose result carries the server instructions: `initialize` (2025 protocol) and `server/discover` (2026 protocol). https://github.com/hannoeru/kioku/blob/main/docs/tools.md#server-instructions */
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

async function connectionInstructions(): Promise<string> {
  try {
    return serverInstructions(await vaultStub(workerEnv).status())
  }
  catch (error) {
    console.error('server instructions without status lines: the vault status failed', { error })
    return serverInstructions(undefined)
  }
}

const corsHeaders = {
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'mcp-session-id',
  'Access-Control-Max-Age': '86400',
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers)
  for (const [name, value] of Object.entries(corsHeaders))
    headers.set(name, value)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

function dnsRebindingRejection(request: Request, allowedHostnames: string[]): Response | undefined {
  return hostHeaderValidationResponse(request, allowedHostnames) ?? originValidationResponse(request, localhostAllowedOrigins())
}

export function mcpApiHandler(publicOrigin: string) {
  const allowedHostnames = [new URL(publicOrigin).hostname]

  return {
    async fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const { auth, props } = ctx as OAuthResourceContext<AuthProps>
      if (!parseSignInConfig(env).allowedGithubIds.has(props.githubId))
        return invalidToken(auth)
      if (!hasScopes(auth.scope, ['memory:read']))
        return insufficientScope(auth, ['memory:read'])
      if (new URL(request.url).pathname !== '/mcp')
        return withCors(new Response('Not Found', { status: 404 }))
      const rejection = dnsRebindingRejection(request, allowedHostnames)
      if (rejection)
        return withCors(rejection)
      const caller = auth.clientId === undefined
        ? undefined
        : callerFrom({
            token: auth.token,
            clientId: auth.clientId,
            scopes: [...auth.scope],
          }, props)
      const instructions = await wantsInstructions(request)
        ? await connectionInstructions()
        : undefined
      return withCors(await createMcpHandler(() => createKiokuServer(caller, instructions)).fetch(request))
    },
  }
}

/** The same challenge that workers-oauth-provider sends for an unknown token, so clients start a new sign-in. https://github.com/cloudflare/workers-oauth-provider */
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
