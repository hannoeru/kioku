#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const exactVersion = /^\d+\.\d+\.\d+(?:-[\w.]+)?$/
const dependencyFields = ['dependencies', 'devDependencies', 'optionalDependencies']
const nodePackages = new Set(['packages/cli', 'packages/eval', 'integrations/pi'])

const replacedPackages = {
  'valibot': 'zod, the one schema library (the MCP SDK requires it)',
  'yup': 'zod, the one schema library (the MCP SDK requires it)',
  'joi': 'zod, the one schema library (the MCP SDK requires it)',
  'superstruct': 'zod, the one schema library (the MCP SDK requires it)',
  'arktype': 'zod, the one schema library (the MCP SDK requires it)',
  '@sinclair/typebox': 'zod, the one schema library (the MCP SDK requires it)',
  'typebox': 'zod, the one schema library (the MCP SDK requires it)',
  'agents': '`createMcpHandler` from `@modelcontextprotocol/server` (MCP SDK v2), which replaced `McpAgent`',
  '@modelcontextprotocol/sdk': '`@modelcontextprotocol/server` (MCP SDK v2)',
  '@cloudflare/vitest-pool-workers': '`@cloudflare/vitest-plugin`',
  'wrangler': 'the `cf` CLI with `packages/worker/cloudflare.config.ts`',
}

export function checkPackageJson(file, json) {
  const failures = []
  const dir = path.posix.dirname(file)
  for (const field of dependencyFields) {
    for (const [name, version] of Object.entries(json[field] ?? {})) {
      if (version !== 'workspace:*' && !exactVersion.test(version))
        failures.push(`${file}: ${field}.${name} is \`${version}\`. Pin it to an exact version, such as the one in pnpm-lock.yaml.`)
      if (name === '@types/node' && !nodePackages.has(dir))
        failures.push(`${file}: @types/node goes only in the packages that run in Node (${[...nodePackages].join(', ')}). The worker gets its types from \`cf workers types\`.`)
      if (replacedPackages[name])
        failures.push(`${file}: do not add ${name}. Use ${replacedPackages[name]}.`)
    }
  }
  return failures
}

export function checkWorkerConfig(files, read) {
  const failures = []
  for (const file of files) {
    if (/(?:^|\/)wrangler\.(?:toml|json|jsonc)$/.test(file))
      failures.push(`${file}: do not add a Wrangler configuration file. packages/worker/cloudflare.config.ts is the only Worker configuration, and the \`cf\` CLI reads it.`)
  }
  if (!files.includes('packages/worker/cloudflare.config.ts'))
    failures.push('packages/worker/cloudflare.config.ts is missing. It is the only Worker configuration.')
  const vitestConfig = read('packages/worker/vitest.config.ts')
  if (!/\bremoteBindings: false\b/.test(vitestConfig))
    failures.push('packages/worker/vitest.config.ts: keep `remoteBindings: false` in cloudflareTest(), so that tests need no Cloudflare account. Give a binding with no local simulation (such as Workers AI) a fake in miniflare.serviceBindings.')
  if (!/\boutboundService: 'outbound'/.test(vitestConfig))
    failures.push('packages/worker/vitest.config.ts: keep `outboundService: \'outbound\'` (test/fakes/outbound.mjs), so that no worker test reaches the network.')
  for (const file of files.filter(file => /^packages\/[^/]+\/test\//.test(file))) {
    if (/process\.env(?:\.|\[')CLOUDFLARE_/.test(read(file)))
      failures.push(`${file}: a test must not read a CLOUDFLARE_* variable. Tests run with no Cloudflare account; use a fake binding.`)
  }
  return failures
}

export function checkSecrets(read, isIgnored) {
  const failures = []
  for (const file of ['packages/worker/.dev.vars', 'packages/worker/.dev.vars.production']) {
    if (!isIgnored(file))
      failures.push(`.gitignore: ${file} must be ignored, because it holds local secrets.`)
  }
  if (isIgnored('packages/worker/.dev.vars.example'))
    failures.push('.gitignore: packages/worker/.dev.vars.example must not be ignored. It lists the secret names.')
  const example = read('packages/worker/.dev.vars.example')
  const listed = new Set([
    ...example.matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm),
  ].map(match => match[1]))
  for (const [, name] of read('packages/worker/cloudflare.config.ts').matchAll(/\b([A-Z][A-Z0-9_]*): [^,\n]*bindings\.secret\(\)/g)) {
    if (!listed.has(name))
      failures.push(`packages/worker/.dev.vars.example: add \`${name}=\` (or \`# ${name}=\` when it is optional). cloudflare.config.ts declares it as a secret.`)
  }
  return failures
}

const htmlSinks = /\bv-html\b|\.(?:inner|outer)HTML\s*=|\binsertAdjacentHTML\(|\bdocument\.write\(/

export function checkDashboardHtml(files, read) {
  return files
    .filter(file => file.startsWith('packages/dashboard/src/') && htmlSinks.test(read(file)))
    .map(file => `${file}: do not render HTML from a string. Note text is untrusted: build the page from the Markdown syntax tree, as packages/dashboard/src/components/notes/MarkdownBody.ts does.`)
}

export function checkSecretRulesDocumented(read) {
  const ids = [
    ...read('packages/worker/src/secrets/rules.ts').matchAll(/^\s+id: '([\w-]+)'/gm),
  ].map(match => match[1])
  const rows = new Set([
    ...read('docs/secret-scanning.md').matchAll(/^\| `([\w-]+)` \|/gm),
  ].map(match => match[1]))
  const failures = ids
    .filter(id => !rows.has(id))
    .map(id => `docs/secret-scanning.md: add a row for the secret rule \`${id}\` to the table in "Rules".`)
  const known = new Set(ids)
  for (const row of rows) {
    if (!known.has(row))
      failures.push(`docs/secret-scanning.md: the table lists \`${row}\`, but SECRET_RULES in packages/worker/src/secrets/rules.ts has no such rule.`)
  }
  return failures
}

function main() {
  const root = path.resolve(import.meta.dirname, '..')
  const files = execFileSync('git', [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
  ], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(file => file && existsSync(path.join(root, file)))
  const read = file => readFileSync(path.join(root, file), 'utf8')
  function isIgnored(file) {
    try {
      execFileSync('git', [
        'check-ignore',
        '--quiet',
        '--no-index',
        file,
      ], { cwd: root, stdio: 'ignore' })
      return true
    }
    catch {
      return false
    }
  }
  const failures = [
    ...files.filter(file => file.endsWith('package.json')).flatMap(file => checkPackageJson(file, JSON.parse(read(file)))),
    ...checkWorkerConfig(files, read),
    ...checkSecrets(read, isIgnored),
    ...checkDashboardHtml(files, read),
    ...checkSecretRulesDocumented(read),
  ]
  if (failures.length) {
    console.error(failures.join('\n'))
    console.error(`\ncheck-repo: ${failures.length} failures.`)
    process.exitCode = 1
  }
  else {
    console.log('check-repo: pass.')
  }
}

if (import.meta.main)
  main()
