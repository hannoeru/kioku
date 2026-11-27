import type { Session } from './session.ts'
import { defineCommand } from 'citty'
import { callTool, connect } from './connection.ts'

export interface AgentDeps {
  session: Session
  env: Record<string, string | undefined>
  cwd: string
}

const typedSearches = ['lex', 'vec', 'hyde'] as const

export const originArg = {
  type: 'string',
  description: 'Public origin of Kioku, for example https://kioku.example.com (default: KIOKU_ORIGIN).',
} as const

const jsonArg = { type: 'boolean', description: 'Print the structured result as JSON.' } as const

// citty keeps only the last value of a repeated flag, so repeated flags are read from the raw arguments in order.
export function flagValues(rawArgs: string[], names: readonly string[]): { name: string, value: string }[] {
  const values: { name: string, value: string }[] = []
  for (let index = 0; index < rawArgs.length; index++) {
    const arg = rawArgs[index]!
    if (arg === '--')
      break
    const match = /^--([^=]+)(?:=(.*))?$/s.exec(arg)
    if (!match || !names.includes(match[1]!))
      continue
    const value = match[2] ?? rawArgs[++index]
    if (value === undefined)
      throw new Error(`--${match[1]} needs a value.`)
    values.push({ name: match[1]!, value })
  }
  return values
}

function positiveInt(flag: string, value: string | undefined): number | undefined {
  if (value === undefined)
    return undefined
  if (!/^[1-9]\d*$/.test(value))
    throw new Error(`--${flag} must be a positive whole number. Got ${JSON.stringify(value)}.`)
  return Number(value)
}

function vaultsOf(value: string | undefined): string[] | '*' | undefined {
  if (value === undefined)
    return undefined
  return value === '*'
    ? '*'
    : value.split(',').map(name => name.trim()).filter(Boolean)
}

export interface Target {
  ref: string
  fromLine?: number
  maxLines?: number
}

export function parseTarget(value: string): Target {
  const match = /^(.+?)(?::(\d+)(?::(\d+))?)?$/.exec(value)!
  return {
    ref: match[1]!,
    ...(match[2] !== undefined && {
      fromLine: positiveInt('from_line', match[2]),
    }),
    ...(match[3] !== undefined && {
      maxLines: positiveInt('max_lines', match[3]),
    }),
  }
}

function vaultOfUrl(ref: string): string | undefined {
  return /^memory:\/\/([^/]+)/.exec(ref)?.[1]
}

function print(session: Session, json: boolean, result: { text: string, structured: unknown }): void {
  session.say(json
    ? JSON.stringify(result.structured, null, 2)
    : result.text)
}

export function searchCommand(deps: AgentDeps) {
  return defineCommand({
    meta: { name: 'search', description: 'Search memory (memory_search). Reads the token from KIOKU_TOKEN.' },
    args: {
      'query': { type: 'positional', required: false, description: 'Plain query: keyword and meaning search. Optional with --lex, --vec or --hyde.' },
      'lex': { type: 'string', description: 'Typed search by keywords ("phrase", -term, prefix*). Repeat it; the order of --lex, --vec and --hyde is kept, and the first counts double.' },
      'vec': { type: 'string', description: 'Typed search by meaning: a question. Repeatable.' },
      'hyde': { type: 'string', description: 'Typed search by meaning: a short passage that looks like the note you expect. Repeatable.' },
      'vault': { type: 'string', description: 'Vault to search (default: the first vault of the token).' },
      'vaults': { type: 'string', description: 'Several vaults, comma-separated, or "*" for all vaults of the token.' },
      'path-prefix': { type: 'string', description: 'Only notes whose path starts with this text, such as projects/ or a collection name and /.' },
      'type': { type: 'string', description: 'Only notes of this note type. Repeatable.' },
      'tag': { type: 'string', description: 'Only notes with this tag. Repeatable; every tag must match.' },
      'limit': { type: 'string', alias: 'n', description: 'Number of results, 1 to 50 (default: 10).' },
      'json': jsonArg,
      'files': { type: 'boolean', description: 'Print one memory:// URL with the line of the hit per line, such as memory://personal/fact/a:12.' },
      'origin': originArg,
    },
    async run({ args, rawArgs }) {
      if (args.json && args.files)
        throw new Error('Pass --json or --files, not both.')
      const searches = flagValues(rawArgs, typedSearches).map(({ name, value }) => ({ type: name, query: value }))
      if (searches.length > 0 && args.query !== undefined)
        throw new Error('Pass a plain query or --lex, --vec and --hyde, not both.')
      if (searches.length === 0 && args.query === undefined)
        throw new Error('Pass a query, or one or more --lex, --vec or --hyde.')
      const types = flagValues(rawArgs, ['type']).map(entry => entry.value)
      const tags = flagValues(rawArgs, ['tag']).map(entry => entry.value)
      const filters = {
        ...(args['path-prefix'] !== undefined && { path_prefix: args['path-prefix'] }),
        ...(types.length > 0 && {
          type: types.length === 1
            ? types[0]
            : types,
        }),
        ...(tags.length > 0 && { tags }),
      }
      const limit = positiveInt('limit', args.limit)
      const vaults = vaultsOf(args.vaults)
      const toolArgs = {
        ...(searches.length > 0
          ? { searches }
          : { query: args.query }),
        ...(args.vault !== undefined && { vault: args.vault }),
        ...(vaults !== undefined && { vaults }),
        ...(Object.keys(filters).length > 0 && { filters }),
        ...(limit !== undefined && { limit }),
      }
      const connection = connect(deps.session, args.origin ?? deps.env.KIOKU_ORIGIN, deps.env.KIOKU_TOKEN)
      const result = await callTool(deps.session, connection, 'memory_search', toolArgs)
      if (args.files) {
        const hits = (result.structured.results ?? []) as { url: string, line: number }[]
        for (const hit of hits)
          deps.session.say(`${hit.url}:${hit.line}`)
        return
      }
      print(deps.session, args.json === true, result)
    },
  })
}

const NOT_FOUND = /^Not found in [^\n]+: [^\n]+$/

// The vault of the targets when every target is a memory:// URL of the same vault.
function vaultOfTargets(targets: Target[]): string | undefined {
  const vaults = new Set(targets.map(target => vaultOfUrl(target.ref)))
  const [vault] = vaults
  return vaults.size === 1
    ? vault
    : undefined
}

export function getCommand(deps: AgentDeps) {
  return defineCommand({
    meta: { name: 'get', description: 'Read notes by ID, path or memory:// URL, or the notes that match a glob (memory_read). Reads the token from KIOKU_TOKEN.' },
    args: {
      'target': { type: 'positional', required: false, description: 'One or more <id|path|memory://url>. One target can have :<from_line>[:<max_lines>], such as fact/a:12:40.' },
      'glob': { type: 'string', description: 'Read every active note whose path matches this glob instead, such as projects/kioku/**.' },
      'max-bytes': { type: 'string', description: 'Glob reads: the byte budget for all bodies together (1000 to 1000000).' },
      'version': { type: 'string', description: 'Read this version of each note instead of the current one.' },
      'vault': { type: 'string', description: 'Vault to read (default: the vault of the memory:// URLs, else the first vault of the token).' },
      'json': jsonArg,
      'origin': originArg,
    },
    async run({ args }) {
      const targets = args._.map(parseTarget)
      if ((targets.length === 0) === (args.glob === undefined))
        throw new Error('Pass one or more notes (<id|path|memory://url>[:<from_line>[:<max_lines>]]) or --glob, not both and not neither.')
      const [first] = targets
      if (targets.length > 1 && targets.some(target => target.fromLine !== undefined))
        throw new Error('A line range (:<from_line>[:<max_lines>]) needs exactly one note. Read the notes without a range, or one note at a time.')
      const vault = args.vault ?? vaultOfTargets(targets)
      const maxBytes = positiveInt('max-bytes', args['max-bytes'])
      const version = positiveInt('version', args.version)
      const toolArgs = {
        ...(targets.length > 0
          ? {
              ids: targets.map(target => target.ref),
            }
          : { glob: args.glob }),
        ...(vault !== undefined && { vault }),
        ...(first?.fromLine !== undefined && { from_line: first.fromLine }),
        ...(first?.maxLines !== undefined && { max_lines: first.maxLines }),
        ...(maxBytes !== undefined && { max_bytes: maxBytes }),
        ...(version !== undefined && { version }),
      }
      const connection = connect(deps.session, args.origin ?? deps.env.KIOKU_ORIGIN, deps.env.KIOKU_TOKEN)
      const result = await callTool(deps.session, connection, 'memory_read', toolArgs)
      if (targets.length === 0) {
        print(deps.session, args.json === true, result)
        return
      }
      if ((result.structured.notes as unknown[] | undefined)?.length === 0)
        throw new Error(result.text)
      const paragraphs = result.text.split('\n\n')
      const notFound: string[] = []
      while (paragraphs.length > 1 && NOT_FOUND.test(paragraphs.at(-1)!))
        notFound.unshift(paragraphs.pop()!)
      print(deps.session, args.json === true, {
        text: paragraphs.join('\n\n'),
        structured: result.structured,
      })
      for (const line of notFound)
        deps.session.warn(line)
    },
  })
}

export function statusCommand(deps: AgentDeps) {
  return defineCommand({
    meta: { name: 'status', description: 'Show the token\'s user, scopes and vaults with their note counts (memory_status). Reads the token from KIOKU_TOKEN.' },
    args: {
      json: jsonArg,
      origin: originArg,
    },
    async run({ args }) {
      const connection = connect(deps.session, args.origin ?? deps.env.KIOKU_ORIGIN, deps.env.KIOKU_TOKEN)
      print(deps.session, args.json === true, await callTool(deps.session, connection, 'memory_status', {}))
    },
  })
}
