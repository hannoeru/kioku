import type { AuthBindings } from '../auth/routes'
import { Hono } from 'hono'
import { z } from 'zod'
import { parseSignInConfig } from '../auth/config'
import { hasScopes } from '../auth/scopes'
import { findToken } from '../tokens/store'

interface McpEndpoint {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => Promise<Response>
}

interface ToolResult {
  content: { type: string, text?: string }[]
  structuredContent?: unknown
  isError?: boolean
}

const querySchema = z.object({
  topic: z.string().trim().optional().transform(topic => topic || undefined),
  budget_tokens: z.coerce.number().optional(),
  vault: z.string().optional(),
  format: z.enum(['markdown', 'json']).default('markdown'),
})

const noStore = { 'Cache-Control': 'no-store' }

export function contextRoutes(publicOrigin: string, mcp: McpEndpoint) {
  const app = new Hono<{ Bindings: AuthBindings }>()

  app.get('/api/context', async (c) => {
    const authorization = c.req.header('Authorization') ?? ''
    const token = authorization.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : ''
    const record = await findToken(c.env.OAUTH_KV, token)
    if (!record || !parseSignInConfig(c.env).allowedGithubIds.has(record.githubId)) {
      return plainText('Send a valid personal access token: Authorization: Bearer kioku_pat_...', 401, {
        'WWW-Authenticate': 'Bearer realm="kioku", error="invalid_token"',
      })
    }

    const query = querySchema.safeParse(c.req.query())
    if (!query.success)
      return plainText(`Bad query: ${z.prettifyError(query.error)}`, 400)
    const { topic, budget_tokens, format } = query.data
    const vault = query.data.vault ?? record.vaults[0]!
    if (!hasScopes(record.scopes, ['memory:read']))
      return plainText('This token does not have the memory:read scope.', 403)
    if (!record.vaults.includes(vault))
      return plainText(`Vault ${JSON.stringify(vault)} is not available to this token. Available vaults: ${record.vaults.join(', ')}.`, 403)

    const response = await mcp.fetch(new Request(`${publicOrigin}/mcp`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Host': new URL(publicOrigin).host,
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'memory_context',
          arguments: {
            vault,
            ...(topic !== undefined && { topic }),
            ...(budget_tokens !== undefined && { budget_tokens }),
          },
        },
      }),
    }), c.env, c.executionCtx as ExecutionContext)
    const result = await toolResult(response)
    const text = result.content.map(part => part.text ?? '').join('\n')
    if (result.isError)
      return plainText(text, 400)
    if (format === 'json')
      return c.json(result.structuredContent, 200, noStore)
    return c.body(text, 200, { ...noStore, 'Content-Type': 'text/markdown; charset=utf-8' })
  })

  return app
}

async function toolResult(response: Response): Promise<ToolResult> {
  const body = await response.text()
  const json = response.headers.get('Content-Type')?.includes('text/event-stream')
    ? body.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice('data:'.length).trim()).at(-1)
    : body
  const message = JSON.parse(json ?? 'null') as { result?: ToolResult, error?: unknown } | null
  if (!response.ok || !message?.result)
    throw new Error(`memory_context answered ${response.status}: ${JSON.stringify(message?.error ?? body)}`)
  return message.result
}

function plainText(message: string, status: 400 | 401 | 403, headers: Record<string, string> = {}): Response {
  return new Response(message, {
    status,
    headers: {
      ...noStore,
      ...headers,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  })
}
