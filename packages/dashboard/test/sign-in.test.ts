import type { ConsentRequest } from '../src/api/types'
import type { Mounted } from './harness'
import { afterEach, describe, expect, it, vi } from 'vite-plus/test'
import headers from '../public/_headers?raw'
import { button, FakeServer, mountApp, pageText, settle } from './harness'

let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
})

async function open(url: string, server: FakeServer) {
  mounted = await mountApp(url, server)
  return mounted
}

const authorizeUrl = '/authorize?response_type=code&client_id=c1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&scope=memory%3Aread+memory%3Awrite&state=s1&code_challenge=x&code_challenge_method=S256&resource=https%3A%2F%2Fkioku.example.com%2Fmcp'

function consent(client: Partial<ConsentRequest['client']> = {}, login: string | null = null): ConsentRequest {
  return {
    kind: 'consent',
    handle: 'handle-1',
    client: {
      id: 'c1',
      name: 'Test <b>client</b>',
      domain: null,
      redirectHost: 'claude.ai',
      redirectIsLoopback: false,
      ...client,
    },
    scopes: ['memory:read', 'memory:write'],
    login,
  }
}

function checkbox(label: string): HTMLButtonElement {
  const found = [
    ...document.body.querySelectorAll<HTMLButtonElement>('button[role="checkbox"]'),
  ].find(box => document.body.querySelector(`label[for="${box.id}"]`)?.textContent?.trim() === label)
  if (!found)
    throw new Error(`no checkbox ${label} in:\n${pageText()}`)
  return found
}

describe('consent page', () => {
  it('sends the authorization request to the consent API without a dashboard session and shows the client as text', async () => {
    const server = new FakeServer({ signedIn: false }).on('GET /oauth/consent', consent())
    const app = await open(authorizeUrl, server)

    expect(app.signIns).toEqual([])
    expect(server.callsTo('GET /api/v1/session')).toEqual([])
    expect(Object.fromEntries(server.callsTo('GET /oauth/consent')[0]!.query)).toEqual({
      response_type: 'code',
      client_id: 'c1',
      redirect_uri: 'https://claude.ai/cb',
      scope: 'memory:read memory:write',
      state: 's1',
      code_challenge: 'x',
      code_challenge_method: 'S256',
      resource: 'https://kioku.example.com/mcp',
    })
    expect(document.querySelector('h1')?.textContent?.trim()).toBe('Allow Test <b>client</b> to use Kioku?')
    expect(document.querySelector('h1 b')).toBeNull()
    expect(pageText()).toContain('Access goes to')
    expect(pageText()).toContain('claude.ai')
    expect(pageText()).toContain('After you allow, you sign in with GitHub.')
  })

  it('marks a client that registered itself as not verified', async () => {
    await open(authorizeUrl, new FakeServer({ signedIn: false }).on('GET /oauth/consent', consent()))
    expect(pageText()).toContain('Not verified. This client registered itself. Its name can be anything.')
    expect(pageText()).not.toContain('Client domain')
  })

  it('shows the verified domain of a client ID metadata document client and the signed-in owner', async () => {
    await open(authorizeUrl, new FakeServer({ signedIn: false }).on('GET /oauth/consent', consent({ domain: 'client.example' }, 'owner')))
    expect(pageText()).toContain('Client domain: client.example (from its client ID metadata document).')
    expect(pageText()).not.toContain('Not verified')
    expect(pageText()).toContain('Signed in as owner.')
  })

  it('warns when access goes to an app on this computer', async () => {
    await open(authorizeUrl, new FakeServer({ signedIn: false }).on('GET /oauth/consent', consent({ redirectHost: '127.0.0.1', redirectIsLoopback: true })))
    expect(pageText()).toContain('Access goes to an app on this computer')
    expect(pageText()).toContain('Kioku sends the access to 127.0.0.1. Any local program can listen there.')
  })

  it('does not warn when access goes to a public host', async () => {
    await open(authorizeUrl, new FakeServer({ signedIn: false }).on('GET /oauth/consent', consent()))
    expect(pageText()).not.toContain('Access goes to an app on this computer')
  })

  it('posts Allow with the handle and the ticked scopes, then follows the redirect', async () => {
    const server = new FakeServer({ signedIn: false })
      .on('GET /oauth/consent', consent())
      .on('POST /oauth/consent', { kind: 'redirect', redirectTo: 'https://github.com/login/oauth/authorize?state=s' })
    const app = await open(authorizeUrl, server)

    checkbox('memory:write').click()
    await settle()
    button('Allow').click()
    await vi.waitFor(() => expect(app.navigations).toEqual(['https://github.com/login/oauth/authorize?state=s']))

    const [post] = server.callsTo('POST /oauth/consent')
    expect(post!.headers.get('Content-Type')).toBe('application/json')
    expect(post!.body).toEqual({
      handle: 'handle-1',
      decision: 'approve',
      scopes: ['memory:read'],
    })
    expect(button('Deny').disabled).toBe(true)
  })

  it('posts Deny and sends the browser back to the client', async () => {
    const server = new FakeServer({ signedIn: false })
      .on('GET /oauth/consent', consent())
      .on('POST /oauth/consent', { kind: 'redirect', redirectTo: 'https://claude.ai/cb?error=access_denied&state=s1' })
    const app = await open(authorizeUrl, server)

    button('Deny').click()
    await vi.waitFor(() => expect(app.navigations).toEqual(['https://claude.ai/cb?error=access_denied&state=s1']))
    expect(server.callsTo('POST /oauth/consent')[0]!.body).toEqual({ handle: 'handle-1', decision: 'deny', scopes: [] })
  })

  it('goes straight back to the client when the server remembers the consent', async () => {
    const server = new FakeServer({ signedIn: false }).on('GET /oauth/consent', { kind: 'redirect', redirectTo: 'https://claude.ai/cb?code=c&state=s1' })
    const app = await open(authorizeUrl, server)
    expect(app.navigations).toEqual(['https://claude.ai/cb?code=c&state=s1'])
    expect(pageText()).toContain('Returning to the app…')
  })

  it('shows why the server refused the request', async () => {
    const server = new FakeServer({ signedIn: false }).on('GET /oauth/consent', { error: 'invalid_request', message: 'Invalid redirect URI' }, 400)
    const app = await open(authorizeUrl, server)
    expect(pageText()).toContain('Invalid redirect URI')
    expect(app.signIns).toEqual([])
  })

  it('shows a refused decision and stays on the page', async () => {
    const server = new FakeServer({ signedIn: false })
      .on('GET /oauth/consent', consent())
      .on('POST /oauth/consent', { error: 'invalid_request', message: 'This authorization expired or was already used; start again' }, 400)
    const app = await open(authorizeUrl, server)

    button('Allow').click()
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('This authorization expired or was already used; start again'))
    expect(app.navigations).toEqual([])
  })
})

describe('recovery sign-in page', () => {
  async function submitToken(value: string) {
    const input = document.querySelector<HTMLInputElement>('input[name="token"]')!
    input.value = value
    input.dispatchEvent(new Event('input'))
    await settle()
    input.form!.requestSubmit()
    await settle()
  }

  it('shows the password form without a dashboard session', async () => {
    const server = new FakeServer({ signedIn: false })
    const app = await open('/recover', server)
    expect(app.signIns).toEqual([])
    expect(server.callsTo('GET /api/v1/session')).toEqual([])
    expect(document.querySelector('h1')?.textContent?.trim()).toBe('Recovery sign-in')
    expect(document.querySelector('input[name="token"]')?.getAttribute('type')).toBe('password')
  })

  it('shows the error of a wrong token and stays on the page', async () => {
    const server = new FakeServer({ signedIn: false }).on('POST /api/recover', { error: 'forbidden', message: 'Wrong token.' }, 403)
    const app = await open('/recover', server)

    await submitToken('not-the-token')

    expect(server.callsTo('POST /api/recover')[0]!.body).toEqual({ token: 'not-the-token' })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Wrong token.')
    expect(app.navigations).toEqual([])
    expect(app.signIns).toEqual([])
  })

  it('opens the dashboard after the server accepts the token', async () => {
    const server = new FakeServer({ signedIn: false }).on('POST /api/recover', null, 204)
    const app = await open('/recover', server)

    await submitToken('the-break-glass-token')

    await vi.waitFor(() => expect(app.navigations).toEqual(['/']))
  })
})

describe('sign-in error page', () => {
  it('names the reason that the server gives and links to a new sign-in', async () => {
    const server = new FakeServer({ signedIn: false })
    const app = await open('/sign-in-error?reason=other_browser', server)
    expect(app.signIns).toEqual([])
    expect(pageText()).toContain('This sign-in was not started in this browser.')
    expect(document.querySelector('a[href="/login?return_to=%2F"]')).not.toBeNull()
  })

  it('shows the general message for a reason that it does not know', async () => {
    await open('/sign-in-error?reason=<script>', new FakeServer({ signedIn: false }))
    expect(pageText()).toContain('Kioku could not finish the sign-in.')
    expect(pageText()).not.toContain('<script>')
  })
})

describe('clickjacking protection', () => {
  it('forbids framing of every page, the sign-in pages included', () => {
    const [path, ...rules] = headers.trim().split('\n').map(line => line.trim())
    expect(path).toBe('/*')
    expect(rules).toContain('X-Frame-Options: DENY')
    expect(rules.find(rule => rule.startsWith('Content-Security-Policy:'))).toContain('frame-ancestors \'none\'')
  })
})
