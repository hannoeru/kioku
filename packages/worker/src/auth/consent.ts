import type { AuthRequest } from '@cloudflare/workers-oauth-provider'
import type { ApiError } from '../api/v1/contract'
import type { ConsentRedirect, ConsentRequest } from './contract'
import type { UpstreamData } from './grant'
import type { AuthBindings } from './routes'
import { AuthorizationError, CimdFetchError } from '@cloudflare/workers-oauth-provider'
import { Hono } from 'hono'
import { z } from 'zod'
import { parseSignInConfig } from './config'
import { CONSENT_PATH, consentDecisionBody } from './contract'
import { createPkcePair, githubAuthorizeUrl } from './github'
import { githubCallbackPath, issueGrant, rememberFor } from './grant'
import { clearClientRevoked, isClientRevoked } from './revoked'
import { defaultScopes, isMemoryScope } from './scopes'
import { readSession } from './session'

class ConsentFailure extends Error {}

function json(body: ConsentRequest | ConsentRedirect | ApiError, headers = new Headers(), status = 200): Response {
  headers.set('Cache-Control', 'no-store')
  headers.delete('Location')
  return Response.json(body, { status, headers })
}

function redirectTo(location: string, headers?: Headers): Response {
  return json({ kind: 'redirect', redirectTo: location }, headers)
}

async function decisionBody(request: Request): Promise<z.output<typeof consentDecisionBody>> {
  if (!request.headers.get('Content-Type')?.startsWith('application/json'))
    throw new ConsentFailure('Send a JSON body with Content-Type: application/json.')
  const body = consentDecisionBody.safeParse(await request.json().catch(() => undefined))
  if (!body.success)
    throw new ConsentFailure(z.prettifyError(body.error))
  return body.data
}

function requestedScopes(requested: string[]): string[] {
  const known = requested.filter(isMemoryScope)
  return known.length > 0
    ? known
    : [...defaultScopes]
}

export function consentRoutes(publicOrigin: string) {
  const githubRedirectUri = `${publicOrigin}${githubCallbackPath}`
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get(CONSENT_PATH, async (c) => {
    const oauth = c.env.OAUTH_PROVIDER
    const config = parseSignInConfig(c.env)
    const parsed = await oauth.parseAuthRequest(c.req.raw)
    const request: AuthRequest = {
      ...parsed,
      scope: requestedScopes(parsed.scope),
    }
    const session = await readSession(c, config)
    if (session && !await isClientRevoked(c.env.OAUTH_KV, request.clientId) && await oauth.isConsentRemembered(c.req.raw, request, rememberFor(config, session)))
      return redirectTo(await issueGrant(oauth, request, session))

    const details = await oauth.describeConsent(request)
    const consent = await oauth.beginConsent(request)
    return json({
      kind: 'consent',
      handle: consent.handle,
      client: {
        id: details.clientId,
        name: details.clientName,
        domain: details.clientDomain ?? null,
        redirectHost: details.redirectHost,
        redirectIsLoopback: details.redirectIsLoopback,
      },
      scopes: request.scope.filter(isMemoryScope),
      login: session?.login ?? null,
    }, consent.headers)
  })

  app.post(CONSENT_PATH, async (c) => {
    const oauth = c.env.OAUTH_PROVIDER
    const config = parseSignInConfig(c.env)
    const body = await decisionBody(c.req.raw)
    if (body.decision === 'deny') {
      const denied = await oauth.denyConsent(c.req.raw, body.handle)
      return redirectTo(denied.redirectTo, denied.headers)
    }

    const session = await readSession(c, config)
    const approved = await oauth.approveConsent(c.req.raw, body.handle, {
      scope: body.scopes.filter(isMemoryScope),
      remember: session && rememberFor(config, session),
    })
    await clearClientRevoked(c.env.OAUTH_KV, approved.request.clientId)
    if (session)
      return redirectTo(await issueGrant(oauth, approved.request, session), approved.headers)

    const pkce = await createPkcePair()
    const upstream = await oauth.beginUpstream(approved.request, {
      data: { verifier: pkce.verifier } satisfies UpstreamData,
      headers: approved.headers,
    })
    return redirectTo(githubAuthorizeUrl(config, githubRedirectUri, upstream.state, pkce.challenge), upstream.headers)
  })

  app.onError((error) => {
    if (error instanceof AuthorizationError && error.redirectTo)
      return redirectTo(error.redirectTo)
    if (error instanceof ConsentFailure)
      return json({ error: 'invalid_request', message: error.message }, undefined, 400)
    if (error instanceof AuthorizationError)
      return json({ error: 'invalid_request', message: error.description }, undefined, 400)
    if (error instanceof CimdFetchError)
      return json({ error: 'invalid_request', message: 'This app could not be verified.' }, undefined, 400)
    console.error('consent failed', error instanceof Error
      ? error.message
      : 'unknown error')
    return json({ error: 'internal', message: 'Authorization failed.' }, undefined, 500)
  })

  return app
}
