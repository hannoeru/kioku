import type { OAuthResourceContext } from '@cloudflare/workers-oauth-provider'
import type { AuthProps } from '../auth/props'
import { insufficientScope } from '@cloudflare/workers-oauth-provider'
import { createMcpHandler } from 'agents/mcp/server'
import { hasScopes } from '../auth/scopes'
import { createKiokuServer } from './server'

export function mcpApiHandler(publicOrigin: string) {
  const mcpHandler = createMcpHandler(createKiokuServer, {
    route: '/mcp',
    allowedHostnames: [new URL(publicOrigin).hostname],
  })

  return {
    fetch(request: Request, env: Env, ctx: ExecutionContext) {
      const { auth } = ctx as OAuthResourceContext<AuthProps>
      if (!hasScopes(auth.scope, ['memory:read']))
        return insufficientScope(auth, ['memory:read'])
      return mcpHandler(request, env, ctx)
    },
  }
}
