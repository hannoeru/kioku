import type { OAuthResourceAuth, OAuthResourceContext, ResolveExternalTokenInput, ResolveExternalTokenResult } from '@cloudflare/workers-oauth-provider'
import type { AuthProps } from '../auth/props'
import { parseSignInConfig } from '../auth/config'
import { grantUserIdFor, normalizeClientName } from '../auth/props'
import { findToken } from './store'

interface ApiHandler {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>
}

export function resolvePersonalAccessToken(resource: string) {
  return async ({ token, env }: ResolveExternalTokenInput<Env>): Promise<ResolveExternalTokenResult | null> => {
    const record = await findToken(env.OAUTH_KV, token)
    if (!record || !parseSignInConfig(env).allowedGithubIds.has(record.githubId))
      return null
    const clientName = normalizeClientName(record.name)
    const props: AuthProps = {
      githubId: record.githubId,
      login: record.login,
      scopes: record.scopes,
      vaults: record.vaults,
      tokenId: record.id,
      ...(clientName !== undefined && { clientName }),
    }
    return { props, audience: resource }
  }
}

// resolveExternalToken cannot report scope, client or subject, so the provider leaves
// ctx.auth.scope empty for external tokens. Fill ctx.auth from the token's props so
// OAuth tokens and personal access tokens reach the MCP handler in one shape.
export function withPersonalAccessTokenAuth(handler: ApiHandler): ApiHandler {
  return {
    fetch(request, env, ctx) {
      const resourceCtx = ctx as OAuthResourceContext<AuthProps> & { auth: OAuthResourceAuth }
      const { props } = resourceCtx
      if (props.tokenId) {
        resourceCtx.auth = {
          ...resourceCtx.auth,
          scope: [...props.scopes],
          clientId: `pat:${props.tokenId}`,
          userId: grantUserIdFor(props),
        }
      }
      return handler.fetch(request, env, ctx)
    },
  }
}
