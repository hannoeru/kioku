import type { ApiError } from '../api/v1/contract'
import type { Actor } from '../vault/model'
import type { AuthBindings } from './routes'
import { Hono } from 'hono'
import { z } from 'zod'
import { vaultStub } from '../vault/stub'
import { parseSignInConfig } from './config'
import { RECOVER_PATH, recoverBody } from './contract'
import { sameSecret } from './crypto'
import { sessionCookie } from './session'

const breakGlassLogin = 'break-glass'

const breakGlassTokenSchema = z.string().min(32, 'BREAK_GLASS_TOKEN must have at least 32 characters').optional()

type RecoverResult = 'success' | 'wrong_token' | 'foreign_origin'

function failure(error: ApiError['error'], message: string, status: 403 | 404): Response {
  return Response.json({ error, message } satisfies ApiError, { status })
}

export function recoverRoutes(publicOrigin: string) {
  const app = new Hono<{ Bindings: AuthBindings, Variables: { breakGlassToken: string } }>()

  app.use(RECOVER_PATH, async (c, next) => {
    const token = breakGlassTokenSchema.parse(c.env.BREAK_GLASS_TOKEN)
    if (token === undefined) {
      c.res = failure('not_found', 'Break-glass sign-in is off on this server.', 404)
    }
    else {
      c.set('breakGlassToken', token)
      await next()
    }
    c.res.headers.set('Cache-Control', 'no-store')
  })

  app.post(RECOVER_PATH, async (c) => {
    const ip = c.req.header('cf-connecting-ip') ?? null
    if (c.req.header('Origin') !== publicOrigin) {
      logAttempt('foreign_origin', ip)
      return failure('forbidden', 'This request must come from this server.', 403)
    }
    const body = c.req.header('Content-Type')?.startsWith('application/json')
      ? recoverBody.safeParse(await c.req.json().catch(() => undefined))
      : undefined
    if (!body?.success || !await sameSecret(body.data.token, c.get('breakGlassToken'))) {
      logAttempt('wrong_token', ip)
      return failure('forbidden', 'Wrong token.', 403)
    }

    const config = parseSignInConfig(c.env)
    const [githubId] = config.allowedGithubIds
    if (githubId === undefined)
      throw new Error('ALLOWED_GITHUB_IDS is empty, so break-glass sign-in has no account to sign in')
    const actor: Actor = { clientId: 'break-glass', clientName: 'Break-glass sign-in', githubId }
    await vaultStub(c.env).breakGlassSignIn(actor)
    c.header('Set-Cookie', await sessionCookie(config, { githubId, login: breakGlassLogin }), { append: true })
    logAttempt('success', ip)
    return c.body(null, 204)
  })

  return app
}

function logAttempt(result: RecoverResult, ip: string | null): void {
  console.warn('break-glass sign-in', { event: 'break_glass_sign_in', result, ip })
}
