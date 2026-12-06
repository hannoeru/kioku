#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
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

function main() {
  const root = path.resolve(import.meta.dirname, '..')
  const files = execFileSync('git', [
    'ls-files',
    '--cached',
    '--others',
    '--exclude-standard',
  ], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
  const read = file => readFileSync(path.join(root, file), 'utf8')
  const failures = [
    ...files.filter(file => file.endsWith('package.json')).flatMap(file => checkPackageJson(file, JSON.parse(read(file)))),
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
