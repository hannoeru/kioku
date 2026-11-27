import type { AuthRequest, OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import type { SignInConfig } from './config'
import type { GithubIdentity } from './github'
import type { AuthProps, GrantMetadata } from './props'
import { grantUserIdFor, normalizeClientName, subjectFor } from './props'

export const githubCallbackPath = '/oauth/github/callback'

export interface UpstreamData {
  verifier: string
}

export function rememberFor(config: SignInConfig, identity: GithubIdentity) {
  return {
    secret: config.cookieSecret,
    subject: subjectFor(identity),
  }
}

export async function issueGrant(oauth: OAuthHelpers, request: AuthRequest, identity: GithubIdentity): Promise<string> {
  const client = await oauth.describeConsent(request)
  const clientName = normalizeClientName(client.clientName)
  const names = {
    ...(clientName !== undefined && { clientName }),
    ...(client.clientDomain !== undefined && { clientDomain: client.clientDomain }),
  }
  const props: AuthProps = {
    githubId: identity.githubId,
    login: identity.login,
    scopes: request.scope,
    ...names,
  }
  const { redirectTo } = await oauth.completeAuthorization({
    request,
    userId: grantUserIdFor(identity),
    metadata: names satisfies GrantMetadata,
    scope: request.scope,
    props,
  })
  return redirectTo
}
