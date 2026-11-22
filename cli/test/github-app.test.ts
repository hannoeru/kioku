import { describe, expect, it } from 'vitest'
import { githubAppManifest, readSignInApp, runManifestFlow } from '../src/github-app.ts'
import { fake } from './fakes.ts'

function start(f: ReturnType<typeof fake>, timeoutMs = 5000) {
  let ready!: (url: string) => void
  const url = new Promise<string>(resolve => ready = resolve)
  const flow = runManifestFlow(f.session, {
    manifest: redirectUrl => githubAppManifest('kioku-octocat', 'https://kioku.example.com', redirectUrl),
    read: readSignInApp,
    timeoutMs,
    onReady: async u => ready(u),
  })
  return { url, flow }
}

async function stateOf(url: string): Promise<string> {
  return (await (await fetch(url)).text()).match(/state=([0-9a-f]+)/)![1]!
}

describe('runManifestFlow', () => {
  it('serves a page that auto-posts a private, permission-free manifest with both callback URLs to GitHub', async () => {
    const f = fake()
    const { url, flow } = start(f)
    const page = await (await fetch(await url)).text()
    expect(page).toMatch(/action="https:\/\/github\.com\/settings\/apps\/new\?state=[0-9a-f]{32}"/)
    expect(page).toContain('document.getElementById(\'f\').submit()')
    const manifest = JSON.parse(page.match(/name="manifest" value="([^"]+)"/)![1]!.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))) as Record<string, unknown>
    expect(manifest).toMatchObject({
      name: 'kioku-octocat',
      public: false,
      default_permissions: {},
      default_events: [],
      hook_attributes: { url: 'https://kioku.example.com', active: false },
      callback_urls: ['https://kioku.example.com/oauth/github/callback', 'http://localhost:8788/oauth/github/callback'],
    })
    expect(manifest.redirect_url).toBe(`${await url}created`)
    f.http('api.github.com', () => Response.json({ client_id: 'id', client_secret: 'secret' }))
    await fetch(`${await url}created?state=${await stateOf(await url)}&code=c`)
    await flow
  })

  it('rejects a redirect with the wrong state and keeps waiting for the right one', async () => {
    const f = fake()
    f.http('api.github.com', () => Response.json({ client_id: 'id', client_secret: 'secret' }))
    const { url, flow } = start(f)
    const base = await url
    const wrong = await fetch(`${base}created?state=forged&code=attacker-code`)
    expect(wrong.status).toBe(400)
    expect(f.requests).toEqual([])
    const right = await fetch(`${base}created?state=${await stateOf(base)}&code=real-code`)
    expect(right.status).toBe(200)
    await flow
    expect(f.requests.map(r => r.url)).toEqual(['https://api.github.com/app-manifests/real-code/conversions'])
    expect(f.requests[0]!.init?.method).toBe('POST')
  })

  it('keeps only the client ID and client secret and drops the private key and webhook secret', async () => {
    const f = fake()
    f.http('api.github.com', () => Response.json({
      id: 7,
      slug: 'kioku-octocat',
      html_url: 'https://github.com/apps/kioku-octocat',
      client_id: 'Iv1.abc',
      client_secret: 'shh',
      pem: '-----BEGIN RSA PRIVATE KEY-----',
      webhook_secret: 'hook',
    }, { status: 201 }))
    const { url, flow } = start(f)
    const base = await url
    await fetch(`${base}created?state=${await stateOf(base)}&code=c`)
    const credentials = await flow
    expect(credentials).toEqual({
      clientId: 'Iv1.abc',
      clientSecret: 'shh',
      slug: 'kioku-octocat',
      htmlUrl: 'https://github.com/apps/kioku-octocat',
    })
    expect(JSON.stringify(credentials)).not.toMatch(/PRIVATE KEY|hook/)
  })

  it('fails when GitHub does not return credentials', async () => {
    const f = fake()
    f.http('api.github.com', () => Response.json({ message: 'Not Found' }, { status: 404 }))
    const { url, flow } = start(f)
    const base = await url
    const done = expect(flow).rejects.toThrow(/HTTP 404/)
    const response = await fetch(`${base}created?state=${await stateOf(base)}&code=c`)
    expect(response.status).toBe(502)
    await done
  })

  it('stops waiting at the safety limit', async () => {
    const f = fake()
    const { flow } = start(f, 1)
    await expect(flow).rejects.toThrow(/not created in time/)
  })
})
