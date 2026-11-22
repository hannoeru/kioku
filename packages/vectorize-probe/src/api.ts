import type { Filter } from './filters.ts'
import { z } from 'zod'
import { DIMENSIONS, METADATA_INDEXES, METRIC } from './fixtures.ts'

export const API_BASE = 'https://api.cloudflare.com/client/v4'
export const PROBE_PREFIX = 'kioku-probe-'

export interface ApiRequest {
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  json?: unknown
  ndjson?: string
  dryRunResult: unknown
}

export type Send = (request: ApiRequest) => Promise<unknown>

const envelope = z.object({
  success: z.boolean(),
  errors: z.array(z.object({
    code: z.number(),
    message: z.string(),
  })).default([]),
  result: z.unknown(),
})

export function liveSend(accountId: string, token: string): Send {
  return async (request) => {
    let body: FormData | string | undefined
    const headers: Record<string, string> = { authorization: `Bearer ${token}` }
    if (request.ndjson !== undefined) {
      body = new FormData()
      body.append('vectors', new Blob([request.ndjson], { type: 'application/x-ndjson' }), 'vectors.ndjson')
    }
    else if (request.json !== undefined) {
      body = JSON.stringify(request.json)
      headers['content-type'] = 'application/json'
    }
    const response = await fetch(`${API_BASE}/accounts/${accountId}${request.path}`, { method: request.method, headers, body })
    const parsed = envelope.safeParse(await response.json().catch(() => undefined))
    if (!parsed.success)
      throw new Error(`${request.method} ${request.path}: HTTP ${response.status}, response is not a Cloudflare API envelope`)
    if (!parsed.data.success) {
      const errors = parsed.data.errors.map(e => `${e.code} ${e.message}`).join('; ')
      throw new Error(`${request.method} ${request.path}: HTTP ${response.status}: ${errors}`)
    }
    return parsed.data.result
  }
}

function abbreviate(value: unknown): unknown {
  if (Array.isArray(value) && value.length > 8 && value.every(v => typeof v === 'number'))
    return `[${value.slice(0, 3).map(v => v.toFixed(4)).join(', ')}, … ${value.length - 3} more numbers]`
  if (Array.isArray(value))
    return value.map(abbreviate)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [
      k,
      abbreviate(v),
    ]))
  }
  return value
}

export function describeRequest(request: ApiRequest): string {
  const lines = [`${request.method} ${API_BASE}/accounts/$CLOUDFLARE_ACCOUNT_ID${request.path}`, '  authorization: Bearer $CLOUDFLARE_API_TOKEN']
  if (request.json !== undefined)
    lines.push(`  json: ${JSON.stringify(abbreviate(request.json))}`)
  if (request.ndjson !== undefined) {
    const rows = request.ndjson.split('\n')
    lines.push(`  multipart field "vectors" (application/x-ndjson, ${rows.length} lines), for example:`)
    for (const row of rows.slice(0, 2))
      lines.push(`    ${JSON.stringify(abbreviate(JSON.parse(row)))}`)
  }
  return lines.join('\n')
}

export function dryRunSend(print: (line: string) => void): Send {
  return async (request) => {
    print(describeRequest(request))
    return request.dryRunResult
  }
}

export function probeIndexName(now: Date, random: string): string {
  return `${PROBE_PREFIX}${now.toISOString().slice(0, 19).replace(/\D/g, '')}-${random}`.toLowerCase()
}

export function assertProbeIndex(name: string): string {
  if (!/^kioku-probe-[a-z0-9-]+$/.test(name) || name.length > 64)
    throw new Error(`refusing to touch index "${name}": only names that start with ${PROBE_PREFIX} are allowed`)
  return name
}

const indexPath = (name: string) => `/vectorize/v2/indexes/${assertProbeIndex(name)}`
const DRY_MUTATION = '00000000-0000-4000-8000-000000000000'

const mutation = z.object({
  mutationId: z.string(),
})
const info = z.object({
  vectorCount: z.number(),
  processedUpToMutation: z.string().nullish(),
})
const metadataList = z.object({
  metadataIndexes: z.array(z.object({
    propertyName: z.string(),
    indexType: z.string(),
  })).default([]),
})
const queryResult = z.object({
  count: z.number(),
  matches: z.array(z.object({
    id: z.string(),
    score: z.number().optional(),
    namespace: z.string().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })).default([]),
})

type IndexInfo = z.infer<typeof info>
type QueryResult = z.infer<typeof queryResult>

export async function createIndex(send: Send, name: string): Promise<void> {
  await send({
    method: 'POST',
    path: '/vectorize/v2/indexes',
    json: {
      name: assertProbeIndex(name),
      description: 'Kioku Vectorize probe, safe to delete',
      config: { dimensions: DIMENSIONS, metric: METRIC },
    },
    dryRunResult: { name },
  })
}

export async function createMetadataIndex(send: Send, name: string, propertyName: string): Promise<string> {
  const result = await send({
    method: 'POST',
    path: `${indexPath(name)}/metadata_index/create`,
    json: { propertyName, indexType: 'string' },
    dryRunResult: { mutationId: DRY_MUTATION },
  })
  return mutation.parse(result).mutationId
}

export async function listMetadataIndexes(send: Send, name: string): Promise<string[]> {
  const result = await send({
    method: 'GET',
    path: `${indexPath(name)}/metadata_index/list`,
    dryRunResult: {
      metadataIndexes: METADATA_INDEXES.map(propertyName => ({ propertyName, indexType: 'string' })),
    },
  })
  return metadataList.parse(result).metadataIndexes.map(m => m.propertyName).sort()
}

export async function insertVectors(send: Send, name: string, ndjson: string, count: number): Promise<string> {
  const result = await send({
    method: 'POST',
    path: `${indexPath(name)}/insert`,
    ndjson,
    dryRunResult: { mutationId: DRY_MUTATION, count },
  })
  return mutation.parse(result).mutationId
}

export async function indexInfo(send: Send, name: string, dryRunVectorCount: number): Promise<IndexInfo> {
  const result = await send({
    method: 'GET',
    path: `${indexPath(name)}/info`,
    dryRunResult: { vectorCount: dryRunVectorCount, processedUpToMutation: DRY_MUTATION },
  })
  return info.parse(result)
}

export async function query(send: Send, name: string, vector: number[], namespace: string, filter: Filter | undefined): Promise<QueryResult> {
  const result = await send({
    method: 'POST',
    path: `${indexPath(name)}/query`,
    json: {
      vector,
      topK: 50,
      returnMetadata: 'all',
      returnValues: false,
      namespace,
      ...(filter
        ? { filter }
        : {}),
    },
    dryRunResult: { count: 0, matches: [] },
  })
  return queryResult.parse(result)
}

export async function deleteIndex(send: Send, name: string): Promise<void> {
  await send({
    method: 'DELETE',
    path: indexPath(name),
    dryRunResult: null,
  })
}
