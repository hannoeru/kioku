import type { Session } from './session.ts'
import { parsePublicOrigin } from './origin.ts'

export interface Connection {
  origin: string
  token: string
}

export interface ToolResult {
  text: string
  structured: Record<string, unknown>
}

export function connect(session: Session, origin: string | undefined, token: string | undefined): Connection {
  if (!origin)
    throw new Error('Pass --origin or set KIOKU_ORIGIN to the public origin of Kioku, for example https://kioku.example.com.')
  const parsed = parsePublicOrigin(origin)
  if (!token)
    throw new Error(`Set KIOKU_TOKEN to a personal access token. Create one at ${parsed}/settings/tokens.`)
  session.masker.add(token)
  return { origin: parsed, token }
}

export class HttpFailure extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

// The PAT routes answer { error, message }; /mcp answers OAuth errors as { error, error_description }.
// A proxy in front of Kioku can still answer with a page that is not JSON.
export async function failureMessage(response: Response): Promise<string> {
  const text = await response.text()
  try {
    const body = JSON.parse(text) as { message?: unknown, error_description?: unknown }
    const message = body.message ?? body.error_description
    if (typeof message === 'string')
      return message
  }
  catch {}
  return text.slice(0, 300)
}

async function refused(connection: Connection, response: Response, what: string): Promise<Error> {
  if (response.status === 401)
    return new Error(`${connection.origin} refused KIOKU_TOKEN (401). Create a personal access token at ${connection.origin}/settings/tokens.`)
  return new HttpFailure(`${what} returned HTTP ${response.status}: ${await failureMessage(response)}`, response.status)
}

export async function api<T>(session: Session, connection: Connection, method: string, path: string, query: Record<string, string>, body?: unknown): Promise<T> {
  const url = new URL(path, connection.origin)
  for (const [key, value] of Object.entries(query))
    url.searchParams.set(key, value)
  const response = await session.fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${connection.token}`,
      ...(body !== undefined && { 'content-type': 'application/json' }),
    },
    ...(body !== undefined && {
      body: JSON.stringify(body),
    }),
  })
  if (!response.ok)
    throw await refused(connection, response, `${method} ${url}`)
  return await response.json() as T
}

interface RpcAnswer {
  error?: { message: string }
  result?: {
    content?: { type: string, text?: string }[]
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }
}

function lastEventData(stream: string): string {
  const events = stream.split(/\r?\n\r?\n/).map(event => event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n'))
  return events.findLast(data => data !== '') ?? ''
}

export async function callTool(session: Session, connection: Connection, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  const url = new URL('/mcp', connection.origin)
  const response = await session.fetch(url, {
    method: 'POST',
    headers: {
      'authorization': `Bearer ${connection.token}`,
      'content-type': 'application/json',
      'accept': 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args },
    }),
  })
  if (!response.ok)
    throw await refused(connection, response, `${name} (POST ${url})`)
  const text = await response.text()
  const answer = JSON.parse(response.headers.get('content-type')?.includes('text/event-stream')
    ? lastEventData(text)
    : text) as RpcAnswer
  if (answer.error)
    throw new Error(`${name} failed: ${answer.error.message}`)
  const content = (answer.result?.content ?? []).flatMap(item => item.type === 'text' && item.text !== undefined
    ? [item.text]
    : []).join('\n')
  if (answer.result?.isError)
    throw new Error(`${name} failed: ${content}`)
  return { text: content, structured: answer.result?.structuredContent ?? {} }
}
