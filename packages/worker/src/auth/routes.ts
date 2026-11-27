import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import type { SignInErrorReason } from './contract'
import type { UpstreamData } from './grant'
import { AuthorizationError, authorizationErrorRedirect } from '@cloudflare/workers-oauth-provider'
import { Hono } from 'hono'
import { parseSignInConfig } from './config'
import { SIGN_IN_ERROR_PATH } from './contract'
import { fetchGithubIdentity } from './github'
import { githubCallbackPath, issueGrant } from './grant'
import { beginLogin, finishLogin, isLoginState, LoginError, parseReturnTo } from './login'
import { readSession, sessionCookie } from './session'

export interface AuthBindings extends Env {
  OAUTH_PROVIDER: OAuthHelpers
}

export function authRoutes(publicOrigin: string) {
  const githubRedirectUri = `${publicOrigin}${githubCallbackPath}`
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get('/login', async (c) => {
    const config = parseSignInConfig(c.env)
    const returnTo = parseReturnTo(c.req.query('return_to'), publicOrigin)
    if (!returnTo)
      throw new LoginError('return_to')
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
    if (error instanceof AuthorizationError && error.redirectTo)
      return redirect(error.redirectTo, new Headers())
    if (!(error instanceof LoginError || error instanceof AuthorizationError)) {
      console.error('sign-in failed', error instanceof Error
        ? error.message
        : 'unknown error')
    }
    return redirect(`${SIGN_IN_ERROR_PATH}?reason=${signInErrorReason(error)}`, new Headers())
  })

  return app
}

function signInErrorReason(error: Error): SignInErrorReason {
  if (error instanceof LoginError)
    return error.reason
  if (error instanceof AuthorizationError) {
    return error.description.includes('browser')
      ? 'other_browser'
      : 'expired'
  }
  return 'failed'
}

function redirect(location: string, headers: Headers): Response {
  headers.set('Location', location)
  headers.set('Cache-Control', 'no-store')
  return new Response(null, { status: 302, headers })
}
