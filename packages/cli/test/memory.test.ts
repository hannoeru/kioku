import type { Fake } from './fakes.ts'
import { runCommand } from 'citty'
import { describe, expect, it } from 'vitest'
import { flagValues, getCommand, parseTarget, searchCommand, statusCommand } from '../src/memory.ts'
import { fake } from './fakes.ts'

const ORIGIN = 'https://kioku.example.com'
const TOKEN = 'kioku_pat_test'

interface ToolCall {
  name: string
  arguments: Record<string, unknown>
  headers: Headers
}

function mcp(f: Fake, answer: (call: ToolCall) => Response = () => toolResponse('ok', {})): ToolCall[] {
  const calls: ToolCall[] = []
  f.http('/mcp', (_url, init) => {
    const body = JSON.parse(String(init!.body)) as { method: string, params: { name: string, arguments: Record<string, unknown> } }
    expect(body.method).toBe('tools/call')
    const call = {
      ...body.params,
      headers: new Headers(init!.headers),
    }
    calls.push(call)
    return answer(call)
  })
  return calls
}

function toolResponse(text: string, structuredContent: Record<string, unknown>, isError = false): Response {
  return Response.json({
    jsonrpc: '2.0',
    id: 1,
    result: {
      content: [
        { type: 'text', text },
      ],
      structuredContent,
      ...(isError && { isError }),
    },
  })
}

function deps(f: Fake, env: Record<string, string> = {}) {
  return {
    session: f.session,
    env: { KIOKU_ORIGIN: ORIGIN, KIOKU_TOKEN: TOKEN, ...env },
    cwd: '/',
  }
}

const hits = {
  vaults: ['personal'],
  results: [
    {
      vault: 'personal',
      id: '01A',
      url: 'memory://personal/fact/a',
      title: 'A',
      path: 'fact/a',
      line: 12,
      score: 0.9,
      snippet: ['a'],
    },
    {
      vault: 'personal',
      id: '01B',
      url: 'memory://personal/notes/b',
      title: 'B',
      path: 'notes/b',
      line: 1,
      score: 0.5,
      snippet: ['b'],
    },
  ],
}

describe('flagValues', () => {
  it('reads repeated flags in order, with a separate value or after =', () => {
    expect(flagValues([
      '--lex',
      'a',
      '--vec=b c',
      'x',
      '--lex',
      'd',
      '--',
      '--lex',
      'e',
    ], ['lex', 'vec'])).toEqual([
      { name: 'lex', value: 'a' },
      { name: 'vec', value: 'b c' },
      { name: 'lex', value: 'd' },
    ])
  })
})

describe('parseTarget', () => {
  it('splits an optional :from_line and :max_lines from an ID, a path or a memory:// URL', () => {
    expect(parseTarget('01JDZ8K4M2QX7V3T9N6B5R1C0A')).toEqual({ ref: '01JDZ8K4M2QX7V3T9N6B5R1C0A' })
    expect(parseTarget('fact/a:12')).toEqual({ ref: 'fact/a', fromLine: 12 })
    expect(parseTarget('memory://work/projects/a:12:40')).toEqual({ ref: 'memory://work/projects/a', fromLine: 12, maxLines: 40 })
  })
})

describe('kioku search', () => {
  it('sends typed searches in the given order with the vaults, filters and limit as memory_search arguments', async () => {
    const f = fake()
    const calls = mcp(f, () => toolResponse('2 notes', hits))

    await runCommand(searchCommand(deps(f)), {
      rawArgs: [
        '--lex',
        '"connection pool" -redis',
        '--vec',
        'why did production slow down',
        '--hyde',
        'The pool ran out.',
        '--lex',
        'pgbouncer',
        '--vaults',
        'personal, work',
        '--path-prefix',
        'notes/',
        '--type',
        'fact',
        '--type',
        'decision',
        '--tag',
        'db',
        '--tag',
        'prod',
        '-n',
        '5',
      ],
    })

    expect(calls).toHaveLength(1)
    expect(calls[0]!.name).toBe('memory_search')
    expect(calls[0]!.arguments).toEqual({
      searches: [
        { type: 'lex', query: '"connection pool" -redis' },
        { type: 'vec', query: 'why did production slow down' },
        { type: 'hyde', query: 'The pool ran out.' },
        { type: 'lex', query: 'pgbouncer' },
      ],
      vaults: ['personal', 'work'],
      filters: {
        path_prefix: 'notes/',
        type: ['fact', 'decision'],
        tags: ['db', 'prod'],
      },
      limit: 5,
    })
    expect(calls[0]!.headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
    expect(calls[0]!.headers.get('accept')).toBe('application/json, text/event-stream')
    expect(f.requests[0]!.url).toBe(`${ORIGIN}/mcp`)
  })

  it('sends a plain query with one vault, one type and "*" for all vaults as given', async () => {
    const f = fake()
    const calls = mcp(f)

    await runCommand(searchCommand(deps(f)), {
      rawArgs: [
        'primary store',
        '--vault',
        'work',
        '--type',
        'decision',
      ],
    })
    await runCommand(searchCommand(deps(f)), {
      rawArgs: ['x', '--vaults', '*'],
    })

    expect(calls.map(call => call.arguments)).toEqual([
      {
        query: 'primary store',
        vault: 'work',
        filters: { type: 'decision' },
      },
      { query: 'x', vaults: '*' },
    ])
  })

  it('prints the tool text by default, the structured result with --json and memory:// URLs with lines with --files', async () => {
    const f = fake()
    mcp(f, () => toolResponse('2 notes in personal.', hits))

    await runCommand(searchCommand(deps(f)), {
      rawArgs: ['a'],
    })
    expect(f.output.splice(0)).toEqual(['2 notes in personal.'])

    await runCommand(searchCommand(deps(f)), {
      rawArgs: ['a', '--json'],
    })
    expect(JSON.parse(f.output.splice(0).join('\n'))).toEqual(hits)

    await runCommand(searchCommand(deps(f)), {
      rawArgs: ['a', '--files'],
    })
    expect(f.output).toEqual(['memory://personal/fact/a:12', 'memory://personal/notes/b:1'])
  })

  it('reads a single-event SSE answer', async () => {
    const f = fake()
    f.http('/mcp', () => new Response(`event: message\ndata: ${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [
          { type: 'text', text: 'from sse' },
        ],
        structuredContent: hits,
      },
    })}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    }))

    await runCommand(searchCommand(deps(f)), {
      rawArgs: ['a', '--files'],
    })

    expect(f.output).toEqual(['memory://personal/fact/a:12', 'memory://personal/notes/b:1'])
  })

  it('refuses a plain query with typed searches, no query at all, a bad limit and --json with --files, before any request', async () => {
    const f = fake()
    const calls = mcp(f)
    const run = (rawArgs: string[]) => runCommand(searchCommand(deps(f)), { rawArgs })

    await expect(run(['a', '--lex', 'b'])).rejects.toThrow('not both')
    await expect(run([])).rejects.toThrow('Pass a query, or one or more --lex')
    await expect(run(['a', '-n', '0'])).rejects.toThrow('--limit must be a positive whole number')
    await expect(run(['a', '--json', '--files'])).rejects.toThrow('Pass --json or --files')
    expect(calls).toEqual([])
  })
})

describe('kioku get', () => {
  it('reads a memory:// URL in its vault with a line range', async () => {
    const f = fake()
    const calls = mcp(f)

    await runCommand(getCommand(deps(f)), {
      rawArgs: ['memory://work/projects/a:12:40'],
    })
    await runCommand(getCommand(deps(f)), {
      rawArgs: [
        'fact/a:3',
        '--version',
        '2',
        '--vault',
        'personal',
      ],
    })
    await runCommand(getCommand(deps(f)), {
      rawArgs: [
        '--glob',
        'projects/**',
        '--max-bytes',
        '5000',
      ],
    })

    expect(calls.map(call => [call.name, call.arguments])).toEqual([
      [
        'memory_read',
        {
          ids: ['memory://work/projects/a'],
          vault: 'work',
          from_line: 12,
          max_lines: 40,
        },
      ],
      [
        'memory_read',
        {
          ids: ['fact/a'],
          vault: 'personal',
          from_line: 3,
          version: 2,
        },
      ],
      [
        'memory_read',
        { glob: 'projects/**', max_bytes: 5000 },
      ],
    ])
  })

  it('needs a note or --glob, not both', async () => {
    const f = fake()
    mcp(f)

    await expect(runCommand(getCommand(deps(f)), { rawArgs: [] })).rejects.toThrow('not both and not neither')
    await expect(runCommand(getCommand(deps(f)), {
      rawArgs: ['fact/a', '--glob', '**'],
    })).rejects.toThrow('not both and not neither')
  })

  it('prints the structured result with --json', async () => {
    const f = fake()
    const read = {
      vault: 'personal',
      notes: [
        { id: '01A', path: 'x' },
      ],
      missing: [],
      skipped: [],
      skipped_total: 0,
    }
    mcp(f, () => toolResponse('# A', read))

    await runCommand(getCommand(deps(f)), {
      rawArgs: ['x', '--json'],
    })

    expect(JSON.parse(f.output.join('\n'))).toEqual(read)
  })

  it('fails when the note does not exist, and not when a glob matches nothing', async () => {
    const f = fake()
    const empty = {
      vault: 'personal',
      notes: [],
      skipped: [],
      skipped_total: 0,
    }
    mcp(f, call => call.arguments.glob
      ? toolResponse('No active notes in personal match "none/**".', { ...empty, missing: [] })
      : toolResponse('Not found in personal: x', {
          ...empty,
          missing: ['x'],
        }))

    await expect(runCommand(getCommand(deps(f)), {
      rawArgs: ['x'],
    })).rejects.toThrow('Not found in personal: x')
    await runCommand(getCommand(deps(f)), {
      rawArgs: ['--glob', 'none/**'],
    })
    expect(f.output).toEqual(['No active notes in personal match "none/**".'])
  })
  it('reads several notes in one call, in the vault of their memory:// URLs', async () => {
    const f = fake()
    const calls = mcp(f)

    await runCommand(getCommand(deps(f)), {
      rawArgs: ['memory://work/a', 'memory://work/b'],
    })
    await runCommand(getCommand(deps(f)), {
      rawArgs: [
        'memory://work/a',
        'fact/b',
        '--version',
        '2',
      ],
    })

    expect(calls.map(call => call.arguments)).toEqual([
      {
        ids: ['memory://work/a', 'memory://work/b'],
        vault: 'work',
      },
      {
        ids: ['memory://work/a', 'fact/b'],
        version: 2,
      },
    ])
  })

  it('refuses a line range with more than one note', async () => {
    const f = fake()
    const calls = mcp(f)

    await expect(runCommand(getCommand(deps(f)), {
      rawArgs: ['fact/a', 'fact/b:3'],
    })).rejects.toThrow('A line range (:<from_line>[:<max_lines>]) needs exactly one note.')
    expect(calls).toEqual([])
  })

  it('prints the notes it found, writes the missing refs to stderr, and fails only when every note is missing', async () => {
    const f = fake()
    const read = {
      vault: 'personal',
      notes: [
        { id: '01A', path: 'fact/a' },
      ],
      missing: ['fact/x', 'fact/y'],
      skipped: [],
      skipped_total: 0,
    }
    mcp(f, call => (call.arguments.ids as string[]).includes('fact/a')
      ? toolResponse('# A\n\nAlpha.\n\nNot found in personal: fact/x, fact/y', read)
      : toolResponse('Not found in personal: fact/x, fact/y', { ...read, notes: [] }))

    await runCommand(getCommand(deps(f)), {
      rawArgs: ['fact/a', 'fact/x', 'fact/y'],
    })
    expect(f.output).toEqual(['# A\n\nAlpha.'])
    expect(f.warnings).toEqual(['Not found in personal: fact/x, fact/y'])

    await runCommand(getCommand(deps(f)), {
      rawArgs: ['fact/a', 'fact/x', 'fact/y', '--json'],
    })
    expect(JSON.parse(f.output[1]!)).toEqual(read)
    expect(f.warnings).toHaveLength(2)

    await expect(runCommand(getCommand(deps(f)), {
      rawArgs: ['fact/x', 'fact/y'],
    })).rejects.toThrow('Not found in personal: fact/x, fact/y')
  })
})

describe('kioku status', () => {
  it('calls memory_status and prints its text', async () => {
    const f = fake()
    const calls = mcp(f, () => toolResponse('Signed in as owner.', { login: 'owner' }))

    await runCommand(statusCommand(deps(f)), { rawArgs: [] })

    expect(calls.map(call => [call.name, call.arguments])).toEqual([
      ['memory_status', {}],
    ])
    expect(f.output).toEqual(['Signed in as owner.'])
  })

  it('takes --origin over KIOKU_ORIGIN', async () => {
    const f = fake()
    mcp(f)

    await runCommand(statusCommand(deps(f)), {
      rawArgs: ['--origin', 'http://localhost:8788'],
    })

    expect(f.requests[0]!.url).toBe('http://localhost:8788/mcp')
  })

  it('fails with a clear message without an origin, without a token, on 401, on a tool error and on a JSON-RPC error', async () => {
    const run = async (f: Fake, env: Record<string, string> = {}) => runCommand(statusCommand(deps(f, env)), { rawArgs: [] })

    await expect(run(fake(), { KIOKU_ORIGIN: '' })).rejects.toThrow('Pass --origin or set KIOKU_ORIGIN')
    await expect(run(fake(), { KIOKU_TOKEN: '' })).rejects.toThrow('Set KIOKU_TOKEN')

    const unauthorized = fake()
    unauthorized.http('/mcp', () => Response.json({ error: 'invalid_token' }, { status: 401 }))
    await expect(run(unauthorized)).rejects.toThrow('refused KIOKU_TOKEN (401)')

    const toolError = fake()
    mcp(toolError, () => toolResponse('vault nope is not bound to this token', {}, true))
    await expect(run(toolError)).rejects.toThrow('memory_status failed: vault nope is not bound to this token')

    const rpcError = fake()
    rpcError.http('/mcp', () => Response.json({
      jsonrpc: '2.0',
      id: 1,
      error: { code: -32602, message: 'Invalid params' },
    }))
    await expect(run(rpcError)).rejects.toThrow('memory_status failed: Invalid params')
  })
})
