#!/usr/bin/env node
// Checks the facts in the Markdown files that a script can compare with the code. Run: node scripts/check-docs.mjs
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const root = path.resolve(import.meta.dirname, '..')

// Each entry accepts one exact text in one file. Keep the reason.
const ignore = [
  { file: 'docs/collections.md', text: 'docs/guides/release', reason: 'a note path in a collection, not a repository path' },
  { file: 'docs/collections.md', text: '.github/workflows/kioku.yml', reason: 'a file that the reader adds to their own repository' },
  { file: 'docs/cli.md', text: 'build', reason: 'the token name `kioku build token`' },
  { file: 'docs/agents/codex.md', text: '.agents/plugins/marketplace.json', reason: 'a file that `kioku plugin chatgpt` writes' },
  { file: 'docs/secret-scanning.md', text: 'DB_PASSWORD', reason: 'an example of a secret in a note' },
  { file: 'docs/secret-scanning.md', text: 'AWS_SECRET_ACCESS_KEY', reason: 'an example of a secret in a note' },
  { file: '.agents/skills/verify-kioku/features/context-hook.md', text: 'CLAUDE_PROJECT_DIR', reason: 'set by Claude Code' },
]

const files = execFileSync('git', [
  'ls-files',
  '--cached',
  '--others',
  '--exclude-standard',
], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)
const fileSet = new Set(files)
const dirSet = new Set(files.flatMap(file => file.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))
function ignoredByGit(candidate) {
  try {
    execFileSync('git', [
      'check-ignore',
      '--quiet',
      '--no-index',
      candidate,
    ], { cwd: root, stdio: 'ignore' })
    return true
  }
  catch {
    return false
  }
}
const rootEntries = new Set(files.map(file => file.split('/')[0]))
const docs = files.filter(file => file.endsWith('.md') && !file.includes('node_modules/'))

const read = file => readFileSync(path.join(root, file), 'utf8')
const sources = prefix => files.filter(file => file.startsWith(prefix) && /\.(?:ts|vue)$/.test(file) && !file.includes('/test/'))
const allText = prefixes => prefixes.flatMap(sources).map(read).join('\n')

// Code facts

function registeredRoutes() {
  const workerFiles = sources('packages/worker/src/')
  const constants = new Map()
  for (const file of workerFiles) {
    for (const [, name, value] of read(file).matchAll(/const (\w+) = '([^']+)'/g))
      constants.set(name, value)
  }
  const routes = []
  for (const file of workerFiles) {
    const prefix = file.includes('/api/v1/')
      ? constants.get('API_BASE')
      : ''
    for (const [, method, literal, name] of read(file).matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*(?:'([^']*)'|(\w+))/g)) {
      const route = literal ?? constants.get(name)
      if (route) {
        routes.push({
          method: method.toUpperCase(),
          path: prefix + route,
        })
      }
    }
  }
  // OAuthProvider serves its endpoints and the metadata documents.
  for (const [, route] of read('packages/worker/src/index.ts').matchAll(/\w+(?:Route|Endpoint): '([^']+)'/g))
    routes.push({ method: '*', path: route })
  routes.push({ method: 'GET', path: '/.well-known/oauth-authorization-server' })
  routes.push({ method: 'GET', path: '/.well-known/oauth-protected-resource/mcp' })
  return routes.map(route => ({
    ...route,
    path: normalizeRoute(route.path),
  }))
}

function normalizeRoute(route) {
  return route
    .replace(/[?#].*$/, '')
    .replace(/[.,;:]+$/, '')
    .replace(/<[^>]+>|:\w+|\{[^}]+\}/g, ':param')
}

const routes = registeredRoutes()
const tools = new Set([
  ...allText(['packages/worker/src/']).matchAll(/registerTool\(\s*'(\w+)'/g),
].map(match => match[1]))

const envNames = new Set(
  [
    'packages/worker/cloudflare.config.ts',
    'packages/worker/.dev.vars.example',
    ...sources('packages/'),
    ...files.filter(file => file.startsWith('.github/workflows/') || file.startsWith('.agents/skills/verify-kioku/scripts/')),
  ]
    .flatMap(file => [
      ...read(file).matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g),
    ].map(match => match[0])),
)

const cliSource = allText(['packages/cli/src/'])
const rootCommand = cliSource.match(/name: 'kioku'[\s\S]*?subCommands: \{([\s\S]*?)\}/)[1]
const commands = new Set([
  ...rootCommand.matchAll(/^\s*(\w+):/gm),
].map(match => match[1]))
const subcommands = {
  collection: new Set([
    ...read('packages/cli/src/collections.ts').matchAll(/meta: \{ name: '([a-z-]+)'/g),
  ].map(match => match[1]).filter(name => name !== 'collection')),
  plugin: new Set(['chatgpt']),
}
const flags = new Set(['help', 'version'])
for (const [, name, body] of cliSource.matchAll(/^\s*'?([a-z][a-z0-9-]*)'?: (\{[^}]*\}|\w+Arg\b)/gm)) {
  if (/type: '(?:string|boolean|enum)'|\.\.\.\w+Arg|^\w+Arg$/.test(body))
    flags.add(name)
}
const aliases = new Set([
  ...cliSource.matchAll(/alias: '([a-z])'/g),
].map(match => match[1]))

// Markdown

function slug(heading) {
  return heading
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

function splitFences(text) {
  const prose = []
  const code = []
  let inFence = false
  for (const line of text.split('\n')) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    ;(inFence ? code : prose).push(line)
  }
  return {
    prose: prose.join('\n'),
    code: code.join('\n'),
  }
}

const anchorCache = new Map()
function anchors(file) {
  if (!anchorCache.has(file)) {
    const seen = new Map()
    const result = new Set()
    for (const [, heading] of splitFences(read(file)).prose.matchAll(/^#{1,6} (.+)$/gm)) {
      const base = slug(heading)
      const count = seen.get(base) ?? 0
      seen.set(base, count + 1)
      result.add(count
        ? `${base}-${count}`
        : base)
    }
    anchorCache.set(file, result)
  }
  return anchorCache.get(file)
}

const failures = []
function fail(file, text, message) {
  if (!ignore.some(entry => entry.file === file && entry.text === text))
    failures.push(`${file}: ${message}`)
}

const exists = file => fileSet.has(file) || dirSet.has(file)

function checkPath(doc, span) {
  const candidate = span.replace(/:\d+(?:-\d+)?$/, '').replace(/\/$/, '')
  if (!/^[\w.@-][\w./@-]*$/.test(candidate) || candidate.startsWith('..'))
    return
  if (!candidate.includes('/'))
    return
  const fromDoc = path.posix.normalize(path.posix.join(path.posix.dirname(doc), candidate))
  if (exists(candidate) || exists(fromDoc) || ignoredByGit(candidate) || files.some(file => file.endsWith(`/${candidate}`)))
    return
  const first = candidate.split('/')[0]
  if (rootEntries.has(first) || ['src', 'test'].includes(first))
    fail(doc, span, `path \`${span}\` does not exist`)
}

function checkLink(doc, target) {
  // The Worker fills {{origin}} when it serves docs/agents/setup*.md.
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('<') || target.startsWith('{{origin}}'))
    return
  const [file, anchor] = target.split('#')
  const resolved = file
    ? path.posix.normalize(path.posix.join(path.posix.dirname(doc), decodeURI(file)))
    : doc
  if (!exists(resolved))
    return fail(doc, target, `link target \`${target}\` does not exist`)
  if (anchor && resolved.endsWith('.md') && !anchors(resolved).has(anchor))
    fail(doc, target, `anchor \`#${anchor}\` is not a heading in ${resolved}`)
}

// A route with a method must match exactly. A route without one may also be the prefix of a registered route.
function checkRoute(doc, method, route) {
  if (/[^/]</.test(route))
    return
  const wanted = normalizeRoute(route.replace(/\*$/, ''))
  const prefix = wanted.endsWith('/')
    ? wanted
    : `${wanted}/`
  const found = routes.some(entry => method
    ? (entry.method === '*' || entry.method === method) && entry.path === wanted
    : entry.path === wanted || entry.path.startsWith(prefix))
  if (!found) {
    fail(doc, route, `no Worker route registers \`${method
      ? `${method} `
      : ''}${route}\``)
  }
}

function checkCommand(doc, line) {
  const unquoted = line.replace(/'[^']*'|"[^"]*"/g, 'QUOTED')
  for (const [, rest] of unquoted.matchAll(/(?:^\s*|[;&|]\s*|\$ |npx |pnpm (?:exec )?)kioku((?: +[^\s|;&`]+)*)/g)) {
    const words = rest.trim().split(/\s+/).filter(Boolean).map(word => word.replace(/[.,:]+$/, ''))
    const [command, sub] = words
    if (command && /^[a-z]+$/.test(command)) {
      if (!commands.has(command))
        fail(doc, command, `kioku has no command \`${command}\``)
      else if (subcommands[command] && /^[a-z]+$/.test(sub ?? '') && !subcommands[command].has(sub))
        fail(doc, sub, `kioku ${command} has no subcommand \`${sub}\``)
    }
    for (const word of words.filter(word => word.startsWith('-'))) {
      const name = word.replace(/^-+/, '').split('=')[0]
      const known = word.startsWith('--')
        ? flags.has(name)
        : aliases.has(name)
      if (!known)
        fail(doc, word, `kioku has no flag \`${word}\``)
    }
  }
}

for (const doc of docs) {
  const text = read(doc)
  const { prose, code } = splitFences(text)
  const spans = [
    ...prose.matchAll(/`([^`\n]+)`/g),
  ].map(match => match[1])
  for (const span of spans)
    checkPath(doc, span)
  for (const [, target] of prose.replace(/`[^`\n]+`/g, '').matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g))
    checkLink(doc, target)
  for (const [, method, route] of text.matchAll(/(?<![\w.-])(?:(GET|POST|PUT|PATCH|DELETE) )?(\/(?:api|oauth|\.well-known)(?:\/[^\s`)"'|,\]]*)?|\/(?:mcp|login|authorize)(?=[\s`?]))/g))
    checkRoute(doc, method, route)
  for (const [, name] of text.matchAll(/(?<![\w/])(memory_[a-z_]+)\b/g)) {
    if (!tools.has(name))
      fail(doc, name, `the MCP server registers no tool \`${name}\``)
  }
  for (const span of spans) {
    if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(span) && !envNames.has(span))
      fail(doc, span, `\`${span}\` is not a name in the Worker config, .dev.vars.example, the workflows or the package sources`)
  }
  for (const line of [
    ...spans,
    ...code.split('\n'),
  ])
    checkCommand(doc, line)
}

if (failures.length) {
  console.error(failures.join('\n'))
  console.error(`\ncheck-docs: ${failures.length} failures in ${docs.length} Markdown files.`)
  process.exitCode = 1
}
else {
  console.log(`check-docs: ${docs.length} Markdown files pass.`)
}
