import { describe, expect, it } from 'vite-plus/test'
import { call, origin, patConnection, resource } from './fixtures/mcp'

const host = new URL(origin).host
const cors = {
  'access-control-allow-headers': 'Content-Type, Accept, Authorization, mcp-session-id, MCP-Protocol-Version, Mcp-Method, Mcp-Name',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-origin': '*',
  'access-control-max-age': '86400',
}

async function post(headers: Record<string, string>, url = resource): Promise<Response> {
  const { token } = await patConnection(['memory:read'])
  return call(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Host': host,
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: {},
    }),
  })
}

function headersOf(response: Response): Record<string, string> {
  return Object.fromEntries(response.headers)
}

describe('/mcp over HTTP', () => {
  it('answers a 2025 request without a protocol version header, with the CORS headers', async () => {
    const response = await post({})
    expect(response.status).toBe(200)
    expect(headersOf(response)).toMatchObject({ ...cors, 'access-control-expose-headers': 'mcp-session-id', 'content-type': 'text/event-stream' })
    expect(await response.text()).toContain('"name":"memory_status"')
  })

  it('refuses a Host that is not the public origin, so DNS rebinding cannot reach the tools', async () => {
    const response = await post({ Host: 'evil.example' })
    expect(response.status).toBe(403)
    expect(headersOf(response)).toMatchObject(cors)
    expect(await response.json()).toMatchObject({
      error: { code: -32000, message: 'Invalid Host: evil.example' },
    })
  })

  it('refuses a browser Origin that is not localhost, and accepts a localhost one', async () => {
    const refused = await post({ Origin: 'https://evil.example' })
    expect(refused.status).toBe(403)
    expect(headersOf(refused)).toMatchObject(cors)
    expect(await refused.json()).toMatchObject({
      error: { message: 'Invalid Origin: evil.example' },
    })
    expect((await post({ Origin: 'http://localhost:5173' })).status).toBe(200)
  })

  it('answers 404 for a path below /mcp', async () => {
    const response = await post({}, `${resource}/other`)
    expect(response.status).toBe(404)
    expect(headersOf(response)).toMatchObject(cors)
  })

  it('answers GET and DELETE with 405, because the server keeps no session', async () => {
    const { token } = await patConnection(['memory:read'])
    for (const method of ['GET', 'DELETE']) {
      const response = await call(resource, {
        method,
        headers: { Authorization: `Bearer ${token}`, Host: host },
      })
      expect(response.status).toBe(405)
      expect(headersOf(response)).toMatchObject({ ...cors, allow: 'POST' })
    }
  })

  it('answers a CORS preflight without a token', async () => {
    const response = await call(resource, {
      method: 'OPTIONS',
      headers: { 'Host': host, 'Origin': 'https://claude.ai', 'Access-Control-Request-Method': 'POST' },
    })
    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://claude.ai')
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')
  })
})
