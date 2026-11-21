import type { AuthProps } from '../../src/auth/props'
import type { MemoryScope } from '../../src/auth/scopes'
import { getOAuthApi } from '@cloudflare/workers-oauth-provider'
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { grantUserIdFor } from '../../src/auth/props'
import worker from '../../src/index'
import { createToken } from '../../src/tokens/store'
import { testVaultName } from './vault'

export const origin = env.PUBLIC_ORIGIN
export const resource = `${origin}/mcp`
export const owner = { githubId: 1001, login: 'owner' }

export const testEnv = {
  ...env,
  GITHUB_CLIENT_ID: 'Iv1.test-client',
  GITHUB_CLIENT_SECRET: 'test-github-secret',
  COOKIE_SECRET: 'test-cookie-secret-with-enough-length',
  ALLOWED_GITHUB_IDS: `${owner.githubId}`,
}

export async function call(input: string, init?: RequestInit): Promise<Response> {
  const ctx = createExecutionContext()
  const response = await worker.fetch(new Request(input, { redirect: 'manual', ...init }) as Request<unknown, IncomingRequestCfProperties>, testEnv, ctx)
  await waitOnExecutionContext(ctx)
  return response
}

export interface Connection {
  token: string
  clientId: string
  tokenId?: string
  vaults: string[]
}

export async function patConnection(scopes: MemoryScope[], vaults = [
  testVaultName(),
]): Promise<Connection> {
  const { token, record } = await createToken(env.OAUTH_KV, {
    name: 'test',
    scopes,
    vaults,
    expiresInDays: 7,
    owner,
  })
  return {
    token,
    clientId: `pat:${record.id}`,
    tokenId: record.id,
    vaults,
  }
}

const callback = 'https://claude.ai/api/mcp/auth_callback'

async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export async function oauthConnection(scopes: MemoryScope[], vaults = [
  testVaultName(),
]): Promise<Connection> {
  const helpers = getOAuthApi({
    apiRoute: '/mcp',
    apiHandler: {
      fetch: () => new Response(null, { status: 404 }),
    },
    defaultHandler: {
      fetch: () => new Response(null, { status: 404 }),
    },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    resourceMetadata: {
      resource,
      authorization_servers: [origin],
    },
  }, testEnv)
  const client = await helpers.createClient({
    redirectUris: [callback],
    tokenEndpointAuthMethod: 'none',
    clientName: 'Test client',
  })
  const verifier = `verifier-${crypto.randomUUID()}-${crypto.randomUUID()}`
  const authorize = new URL(`${origin}/authorize`)
  for (const [key, value] of Object.entries({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: callback,
    scope: scopes.join(' '),
    state: 'state',
    code_challenge: await s256(verifier),
    code_challenge_method: 'S256',
    resource,
  })) {
    authorize.searchParams.set(key, value)
  }
  const request = await helpers.parseAuthRequest(new Request(authorize))
  const props: AuthProps = { ...owner, scopes, vaults }
  const { redirectTo } = await helpers.completeAuthorization({
    request,
    userId: grantUserIdFor(owner),
    metadata: {},
    scope: scopes,
    props,
  })
  const response = await call(`${origin}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: new URL(redirectTo).searchParams.get('code') ?? '',
      redirect_uri: callback,
      client_id: client.clientId,
      code_verifier: verifier,
      resource,
    }),
  })
  if (response.status !== 200)
    throw new Error(`token exchange failed: ${response.status} ${await response.text()}`)
  const { access_token } = await response.json<{ access_token: string }>()
  return { token: access_token, clientId: client.clientId, vaults }
}

export async function rpc(connection: Connection, method: string, params: unknown = {}): Promise<any> {
  const response = await call(resource, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${connection.token}`,
      'Host': new URL(origin).host,
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method,
      params,
    }),
  })
  if (response.status !== 200)
    throw new Error(`${method} answered ${response.status}: ${await response.text()}`)
  const text = await response.text()
  const json = response.headers.get('Content-Type')?.includes('text/event-stream')
    ? text.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).at(-1)
    : text
  const message = JSON.parse(json ?? 'null')
  if (message.error)
    throw new Error(`${method} failed: ${JSON.stringify(message.error)}`)
  return message.result
}

export interface ToolResult {
  content: { type: 'text', text: string }[]
  structuredContent?: any
  isError?: boolean
}

export async function tool(connection: Connection, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
  return rpc(connection, 'tools/call', { name, arguments: args })
}

export function text(result: ToolResult): string {
  return result.content.map(part => part.text).join('\n')
}
