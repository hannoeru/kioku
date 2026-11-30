import { env, exports } from 'cloudflare:workers'
import { describe, expect, it } from 'vite-plus/test'

const origin = env.PUBLIC_ORIGIN

describe('discovery', () => {
  it('publishes protected resource metadata for /mcp', async () => {
    const response = await exports.default.fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
      scopes_supported: ['memory:read', 'memory:write'],
      bearer_methods_supported: ['header'],
    })
  })

  it('advertises CIMD, public clients, registration, PKCE S256 and revocation', async () => {
    const response = await exports.default.fetch(`${origin}/.well-known/oauth-authorization-server`)
    expect(response.status).toBe(200)
    const metadata = await response.json<Record<string, unknown>>()
    expect(metadata).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      revocation_endpoint: `${origin}/oauth/token`,
      client_id_metadata_document_supported: true,
      code_challenge_methods_supported: ['S256'],
      scopes_supported: ['memory:read', 'memory:write', 'memory:admin'],
      protected_resources: [`${origin}/mcp`],
    })
    expect(metadata.token_endpoint_auth_methods_supported).toContain('none')
    expect(metadata.grant_types_supported).toContain('refresh_token')
  })
})

describe('/mcp without a token', () => {
  it('answers 401 with a challenge that points at the resource metadata', async () => {
    const response = await exports.default.fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/list',
        params: {},
      }),
    })
    expect(response.status).toBe(401)
    const challenge = response.headers.get('WWW-Authenticate') ?? ''
    expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`)
    expect(challenge).toContain('scope="memory:read memory:write"')
  })

  it('answers 401 for an unknown bearer token', async () => {
    const response = await exports.default.fetch(`${origin}/mcp`, {
      method: 'POST',
      headers: { 'Authorization': 'Bearer not-a-real-token', 'Content-Type': 'application/json' },
      body: '{}',
    })
    expect(response.status).toBe(401)
  })
})
