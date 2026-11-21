import type { AuthRequest, OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import type { SignInConfig } from './config'
import type { GithubIdentity } from './github'
import type { AuthProps, GrantMetadata } from './props'
import { AuthorizationError, authorizationErrorRedirect, CimdFetchError } from '@cloudflare/workers-oauth-provider'
import { Hono } from 'hono'
import { parseSignInConfig } from './config'
import { renderConsentPage } from './consent-page'
import { createPkcePair, fetchGithubIdentity, githubAuthorizeUrl } from './github'
import { beginLogin, finishLogin, isLoginState, LoginError, parseReturnTo } from './login'
import { defaultVaults, grantUserIdFor, normalizeClientName, subjectFor } from './props'
import { clearClientRevoked, isClientRevoked } from './revoked'
import { isMemoryScope } from './scopes'
import { readSession, sessionCookie } from './session'

export interface AuthBindings extends Env {
  OAUTH_PROVIDER: OAuthHelpers
}

interface UpstreamData {
  verifier: string
}

const githubCallbackPath = '/oauth/github/callback'

export function authRoutes(publicOrigin: string) {
  const githubRedirectUri = `${publicOrigin}${githubCallbackPath}`
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get('/authorize', async (c) => {
    const oauth = c.env.OAUTH_PROVIDER
    const config = parseSignInConfig(c.env)
    const parsed = await oauth.parseAuthRequest(c.req.raw)
    const request: AuthRequest = {
      ...parsed,
      scope: requestedScopes(parsed.scope),
    }
    const session = await readSession(c, config)
    if (session && !await isClientRevoked(c.env.OAUTH_KV, request.clientId) && await oauth.isConsentRemembered(c.req.raw, request, remember(config, session)))
      return redirect(await issueGrant(oauth, request, session), new Headers())

    const details = await oauth.describeConsent(request)
    const consent = await oauth.beginConsent(request)
    consent.headers.set('Content-Type', 'text/html; charset=utf-8')
    const page = await renderConsentPage({
      details,
      handle: consent.handle,
      scopes: request.scope.filter(isMemoryScope),
      vaults: defaultVaults,
      session,
    })
    return new Response(page.toString(), { headers: consent.headers })
  })

  app.post('/authorize', async (c) => {
    const oauth = c.env.OAUTH_PROVIDER
    const config = parseSignInConfig(c.env)
    const form = await c.req.formData()
    const handle = String(form.get('handle') ?? '')
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(c.req.raw, handle)
      return new Response(null, { status: 302, headers: denied.headers })
    }

    const scope = form.getAll('scope').map(String).filter(isMemoryScope)
    const session = await readSession(c, config)
    const approved = await oauth.approveConsent(c.req.raw, handle, {
      scope,
      remember: session && remember(config, session),
    })
    await clearClientRevoked(c.env.OAUTH_KV, approved.request.clientId)
    if (session)
      return redirect(await issueGrant(oauth, approved.request, session), approved.headers)

    const pkce = await createPkcePair()
    const upstream = await oauth.beginUpstream(approved.request, {
      data: { verifier: pkce.verifier } satisfies UpstreamData,
      headers: approved.headers,
    })
    return redirect(githubAuthorizeUrl(config, githubRedirectUri, upstream.state, pkce.challenge), upstream.headers)
  })

  app.get('/login', async (c) => {
    const config = parseSignInConfig(c.env)
    const returnTo = parseReturnTo(c.req.query('return_to'), publicOrigin)
    if (!returnTo)
      return plainText('return_to must be a path on this server', 400)
    c.header('Cache-Control', 'no-store')
    if (await readSession(c, config))
      return c.redirect(returnTo)
    return c.redirect(await beginLogin(c, config, githubRedirectUri, returnTo))
  })

  app.get(githubCallbackPath, async (c) => {
    const config = parseSignInConfig(c.env)
    c.header('Cache-Control', 'no-store')
    if (isLoginState(c.req.query('state') ?? '')) {
      const { identity, returnTo } = await finishLogin(c, config, githubRedirectUri)
      c.header('Set-Cookie', await sessionCookie(config, identity), { append: true })
      return c.redirect(returnTo)
    }

    const oauth = c.env.OAUTH_PROVIDER
    const resumed = await oauth.finishUpstream<UpstreamData>(c.req.raw)
    const code = c.req.query('code')
    if (c.req.query('error') || !code)
      return redirect(authorizationErrorRedirect(resumed.request, 'access_denied'), resumed.headers)

    const identity = await fetchGithubIdentity(config, githubRedirectUri, code, resumed.data.verifier)
    if (!config.allowedGithubIds.has(identity.githubId))
      return redirect(authorizationErrorRedirect(resumed.request, 'access_denied', 'This GitHub account may not use this server'), resumed.headers)

    resumed.headers.append('Set-Cookie', await sessionCookie(config, identity))
    return redirect(await issueGrant(oauth, resumed.request, identity), resumed.headers)
  })

  app.onError((error) => {
    if (error instanceof LoginError)
      return plainText(error.message, error.status)
    if (error instanceof AuthorizationError && error.redirectTo)
      return redirect(error.redirectTo, new Headers())
    if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
      const message = error instanceof AuthorizationError
        ? error.description
        : 'This app could not be verified.'
      return new Response(message, {
        status: 400,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
      })
    }
    console.error('authorization failed', error instanceof Error
      ? error.message
      : 'unknown error')
    return new Response('Authorization failed', {
      status: 500,
      headers: { 'Cache-Control': 'no-store' },
    })
  })

  return app
}

function requestedScopes(requested: string[]): string[] {
  const known = requested.filter(isMemoryScope)
  return known.length > 0
    ? known
    : ['memory:read']
}

function remember(config: SignInConfig, identity: GithubIdentity) {
  return {
    secret: config.cookieSecret,
    subject: subjectFor(identity),
  }
}

async function issueGrant(oauth: OAuthHelpers, request: AuthRequest, identity: GithubIdentity): Promise<string> {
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
    vaults: defaultVaults,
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

function plainText(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

function redirect(location: string, headers: Headers): Response {
  headers.set('Location', location)
  return new Response(null, { status: 302, headers })
}
