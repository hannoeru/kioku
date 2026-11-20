import type { ApiRequest, Send } from '../src/api.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { assertProbeIndex, describeRequest, dryRunSend, liveSend, probeIndexName } from '../src/api.ts'
import { runProbe } from '../src/probe.ts'

const TOKEN = 'test-token-value'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('probe index names', () => {
  it('makes a kioku-probe- name that the guard accepts', () => {
    const name = probeIndexName(new Date('2026-11-21T09:08:07Z'), 'AbC12345')
    expect(name).toBe('kioku-probe-20261121090807-abc12345')
    expect(assertProbeIndex(name)).toBe(name)
  })

  it('refuses any other index name', () => {
    for (const name of [
      'kioku',
      'kioku-vault',
      'my-kioku-probe-1',
      'kioku-probe-../x',
      `kioku-probe-${'a'.repeat(60)}`,
    ])
      expect(() => assertProbeIndex(name), name).toThrow(/refusing/)
  })
})

describe('describeRequest', () => {
  it('prints placeholders instead of the account and token, and shortens vectors', () => {
    const text = describeRequest({
      method: 'POST',
      path: '/vectorize/v2/indexes/kioku-probe-1/query',
      json: {
        vector: Array.from({ length: 1024 }).fill(0.5),
      },
      dryRunResult: null,
    })
    expect(text).toContain('$CLOUDFLARE_ACCOUNT_ID')
    expect(text).toContain('Bearer $CLOUDFLARE_API_TOKEN')
    expect(text).toContain('1021 more numbers')
  })
})

describe('liveSend', () => {
  it('sends the bearer token and returns the result of a successful envelope', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      success: true,
      errors: [],
      messages: [],
      result: { mutationId: 'm1' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const result = await liveSend('acct', TOKEN)({
      method: 'POST',
      path: '/vectorize/v2/indexes',
      json: { a: 1 },
      dryRunResult: null,
    })
    expect(result).toEqual({ mutationId: 'm1' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct/vectorize/v2/indexes')
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${TOKEN}`)
    expect(init.body).toBe('{"a":1}')
  })

  it('uploads ndjson as the multipart field "vectors"', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      success: true,
      result: { mutationId: 'm2' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    await liveSend('acct', TOKEN)({
      method: 'POST',
      path: '/x',
      ndjson: '{"id":"a"}',
      dryRunResult: null,
    })
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    const file = (init.body as FormData).get('vectors') as File
    expect(await file.text()).toBe('{"id":"a"}')
  })

  it('throws the API errors without the token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      success: false,
      errors: [
        { code: 10000, message: 'Authentication error' },
      ],
      result: null,
    }, { status: 403 })))
    const error = await liveSend('acct', TOKEN)({ method: 'GET', path: '/x', dryRunResult: null }).catch((e: Error) => e)
    expect(String(error)).toContain('HTTP 403: 10000 Authentication error')
    expect(String(error)).not.toContain(TOKEN)
  })
})

describe('runProbe', () => {
  const options = (send: Send) => ({
    send,
    name: 'kioku-probe-test',
    print: () => {},
    timeoutMs: 1_000,
    pollIntervalMs: 1,
  })

  it('in dry run sends create, three metadata indexes, the insert, six queries and the delete in order', async () => {
    const requests: ApiRequest[] = []
    const dry = dryRunSend(() => {})
    await runProbe(options(async (r) => {
      requests.push(r)
      return dry(r)
    }))
    const steps = requests.map(r => `${r.method} ${r.path.replace('/vectorize/v2/indexes', '').replace('/kioku-probe-test', '') || '/'}`)
    expect(steps).toEqual([
      'POST /',
      'POST /metadata_index/create',
      'POST /metadata_index/create',
      'POST /metadata_index/create',
      'GET /metadata_index/list',
      'POST /insert',
      'GET /info',
      ...Array.from({ length: 6 }).fill('POST /query'),
      'DELETE /',
    ])
  })

  it('deletes the probe index when a step fails', async () => {
    const dry = dryRunSend(() => {})
    const seen: string[] = []
    const send: Send = async (r) => {
      seen.push(`${r.method} ${r.path}`)
      if (r.path.endsWith('/insert'))
        throw new Error('insert failed')
      return dry(r)
    }
    await expect(runProbe(options(send))).rejects.toThrow('insert failed')
    expect(seen.at(-1)).toBe('DELETE /vectorize/v2/indexes/kioku-probe-test')
  })

  it('polls index info until the insert mutation is processed', async () => {
    const dry = dryRunSend(() => {})
    let infoCalls = 0
    const send: Send = async (r) => {
      if (r.path.endsWith('/insert'))
        return { mutationId: 'insert-mutation' }
      if (r.path.endsWith('/info')) {
        infoCalls++
        return infoCalls < 3
          ? { vectorCount: 0, processedUpToMutation: null }
          : { vectorCount: 30, processedUpToMutation: 'insert-mutation' }
      }
      return dry(r)
    }
    await runProbe(options(send))
    expect(infoCalls).toBe(3)
  })
})
