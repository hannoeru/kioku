import type { Context } from 'hono'
import type { AuthBindings } from '../auth/routes'
import type { TokensPage } from './page'
import { Hono } from 'hono'
import { z } from 'zod'
import { parseSignInConfig } from '../auth/config'
import { sameSecret } from '../auth/crypto'
import { defaultVaults } from '../auth/props'
import { memoryScopes } from '../auth/scopes'
import { readSession, sessionCsrfToken } from '../auth/session'
import { renderTokensPage } from './page'
import { createToken, defaultExpiryDays, expiryDays, listTokens, revokeToken } from './store'

type TokensContext = Context<{ Bindings: AuthBindings }>

const createSchema = z.object({
  name: z.string().trim().min(1, 'Give the token a name.').max(100, 'The name can have at most 100 characters.'),
  scopes: z.array(z.enum(memoryScopes)).min(1, 'Choose at least one scope.'),
  vaults: z.array(z.string().refine(vault => defaultVaults.includes(vault), 'Choose only your own vaults.')).min(1, 'Choose at least one vault.'),
  expiresInDays: z.coerce.number().pipe(z.union(expiryDays.map(days => z.literal(days)))),
})

export function tokenRoutes(publicOrigin: string) {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.use('/tokens/*', securityHeaders)
  app.use('/tokens', securityHeaders)

  app.get('/tokens', async (c) => {
    const config = parseSignInConfig(c.env)
    const session = await readSession(c, config)
    if (!session)
      return c.redirect('/login?return_to=/tokens')
    return render(c, { session, csrf: await csrfFor(c) })
  })

  app.post('/tokens', async (c) => {
    const form = await checkedForm(c, publicOrigin)
    if (form instanceof Response)
      return form
    const parsed = createSchema.safeParse({
      name: form.data.get('name') ?? '',
      scopes: form.data.getAll('scope'),
      vaults: form.data.getAll('vault'),
      expiresInDays: form.data.get('expires_in_days') ?? defaultExpiryDays,
    })
    if (!parsed.success)
      return render(c, { ...form.page, error: parsed.error.issues[0]?.message ?? 'The form is not valid.' }, 400)
    const created = await createToken(c.env.OAUTH_KV, { ...parsed.data, owner: form.page.session })
    return render(c, { ...form.page, created })
  })

  app.post('/tokens/revoke', async (c) => {
    const form = await checkedForm(c, publicOrigin)
    if (form instanceof Response)
      return form
    await revokeToken(c.env.OAUTH_KV, String(form.data.get('id') ?? ''))
    return c.redirect('/tokens', 303)
  })

  return app
}

async function securityHeaders(c: TokensContext, next: () => Promise<void>) {
  await next()
  c.res.headers.set('Cache-Control', 'no-store')
  c.res.headers.set('Content-Security-Policy', 'default-src \'none\'; style-src \'unsafe-inline\'; form-action \'self\'; base-uri \'none\'; frame-ancestors \'none\'')
  c.res.headers.set('X-Frame-Options', 'DENY')
  c.res.headers.set('Referrer-Policy', 'no-referrer')
}

async function checkedForm(c: TokensContext, publicOrigin: string): Promise<Response | { data: FormData, page: Pick<TokensPage, 'session' | 'csrf'> }> {
  const config = parseSignInConfig(c.env)
  const session = await readSession(c, config)
  if (!session)
    return c.text('Sign in first.', 401)
  if (c.req.header('Origin') !== publicOrigin)
    return c.text('This form must come from this server.', 403)
  const csrf = await csrfFor(c)
  const data = await c.req.formData()
  if (!await sameSecret(String(data.get('csrf') ?? ''), csrf))
    return c.text('This form expired. Reload the page.', 403)
  return {
    data,
    page: { session, csrf },
  }
}

async function csrfFor(c: TokensContext): Promise<string> {
  const csrf = await sessionCsrfToken(c, parseSignInConfig(c.env))
  if (!csrf)
    throw new Error('a signed-in request has no session cookie')
  return csrf
}

async function render(c: TokensContext, page: Omit<TokensPage, 'tokens' | 'vaults'>, status: 200 | 400 = 200): Promise<Response> {
  const tokens = await listTokens(c.env.OAUTH_KV)
  return c.html(renderTokensPage({ ...page, tokens, vaults: defaultVaults }), status)
}
