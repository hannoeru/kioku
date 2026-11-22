import type { MiddlewareHandler } from 'hono'
import type { Actor } from '../vault/model'
import type { AuthBindings } from './routes'
import { Hono } from 'hono'
import { html } from 'hono/html'
import { z } from 'zod'
import { signInCap } from '../limits/daily'
import { registeredVaults } from '../vault/registry'
import { vaultStub } from '../vault/stub'
import { parseSignInConfig } from './config'
import { sameSecret } from './crypto'
import { sessionCookie } from './session'

const recoverPath = '/recover'
const breakGlassLogin = 'break-glass'

const breakGlassTokenSchema = z.string().min(32, 'BREAK_GLASS_TOKEN must have at least 32 characters').optional()

const recoverFormSchema = z.object({
  token: z.string().max(1024),
})

type RecoverResult = 'success' | 'wrong_token' | 'foreign_origin'

const securityHeaders: MiddlewareHandler<{ Bindings: AuthBindings }> = async (c, next) => {
  await next()
  c.res.headers.set('Cache-Control', 'no-store')
  c.res.headers.set('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'; form-action \'self\'; base-uri \'none\'; frame-ancestors \'none\'')
  // no-referrer makes browsers send `Origin: null` on the form POST, which the same-origin check refuses.
  c.res.headers.set('Referrer-Policy', 'same-origin')
}

export function recoverRoutes(publicOrigin: string) {
  const app = new Hono<{ Bindings: AuthBindings, Variables: { breakGlassToken: string } }>()

  app.use(recoverPath, async (c, next) => {
    const token = breakGlassTokenSchema.parse(c.env.BREAK_GLASS_TOKEN)
    if (token === undefined)
      return c.notFound()
    c.set('breakGlassToken', token)
    await next()
  }, securityHeaders)

  app.get(recoverPath, c => c.html(recoverPage()))

  app.post(recoverPath, signInCap, async (c) => {
    const ip = c.req.header('cf-connecting-ip') ?? null
    if (c.req.header('Origin') !== publicOrigin) {
      logAttempt('foreign_origin', ip)
      return c.text('This request must come from this server.', 403)
    }
    const form = recoverFormSchema.safeParse(await c.req.parseBody())
    if (!form.success || !await sameSecret(form.data.token, c.get('breakGlassToken'))) {
      logAttempt('wrong_token', ip)
      return c.html(recoverPage('Wrong token.'), 403)
    }

    const config = parseSignInConfig(c.env)
    const [githubId] = config.allowedGithubIds
    if (githubId === undefined)
      throw new Error('ALLOWED_GITHUB_IDS is empty, so break-glass sign-in has no account to sign in')
    const actor: Actor = { clientId: 'break-glass', clientName: 'Break-glass sign-in', githubId }
    const [defaultVault] = await registeredVaults(c.env)
    await vaultStub(c.env, defaultVault!.name).breakGlassSignIn(actor)
    c.header('Set-Cookie', await sessionCookie(config, { githubId, login: breakGlassLogin }), { append: true })
    logAttempt('success', ip)
    return c.redirect('/', 303)
  })

  return app
}

function logAttempt(result: RecoverResult, ip: string | null): void {
  console.warn('break-glass sign-in', { event: 'break_glass_sign_in', result, ip })
}

function recoverPage(error?: string) {
  const message = error
    ? html`<p class="error" role="alert">${error}</p>`
    : ''
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kioku recovery sign-in</title>
<style>
body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
.error { background: #fde2e2; border: 1px solid #d08080; padding: 0.75rem; }
input { font: inherit; width: 100%; box-sizing: border-box; padding: 0.5rem; }
button { font-size: 1rem; padding: 0.5rem 1.25rem; margin-top: 1rem; }
</style>
</head>
<body>
<h1>Recovery sign-in</h1>
<p>Use this page only when GitHub sign-in does not work. Enter the break-glass token that you keep offline.</p>
${message}
<form method="post" action="${recoverPath}">
<label for="token">Break-glass token</label>
<input id="token" name="token" type="password" autocomplete="off" required>
<button type="submit">Sign in</button>
</form>
</body>
</html>`
}
