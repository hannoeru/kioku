import { Buffer } from 'node:buffer'
import { hash } from 'node:crypto'
import { existsSync, globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseRange, rangesIntersect } from './semver-range.mjs'

const dependencyFields = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
  'peerDependencies',
]

function section(text, name, stopAtBlank = false) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex(line => line.trimEnd() === `${name}:`)
  if (start === -1)
    return []

  const result = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim()
      ? !line.startsWith('  ')
      : stopAtBlank) {
      break
    }
    result.push(line)
  }
  return result
}

function unquote(value) {
  if (value.startsWith('"'))
    return JSON.parse(value)
  if (value.startsWith('\''))
    return value.slice(1, -1).replaceAll('\'\'', '\'')
  return value
}

export function readOverrideKeys(workspace) {
  return section(workspace, 'overrides', true).flatMap((line) => {
    const entry = /^ {2}("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#].*?):(?:\s|$)/.exec(line)
    return entry
      ? [
          unquote(entry[1].trimEnd()),
        ]
      : []
  })
}

function parseSelector(selector) {
  const at = selector.indexOf('@', 1)
  if (at === -1)
    return { name: selector, range: null }
  const range = parseRange(selector.slice(at + 1))
  if (!range)
    throw new Error(`Invalid version range in override selector ${selector}`)
  return {
    name: selector.slice(0, at),
    range,
  }
}

export function staleOverrides(keys, manifests) {
  return keys.filter((key) => {
    const selector = key.replace(/:(?:prod|optional|peer)$/, '')
    const separator = selector.search(/(?<=[^ |@])>/)
    const parent = separator === -1
      ? null
      : parseSelector(selector.slice(0, separator))
    const target = parseSelector(selector.slice(separator + 1))
    return !manifests.some((manifest) => {
      if (parent) {
        if (manifest.name !== parent.name)
          return false
        if (parent.range) {
          const version = manifest.version && parseRange(manifest.version)
          if (!version || !rangesIntersect(parent.range, version))
            return false
        }
      }
      return dependencyFields.some((field) => {
        const specifier = manifest[field]?.[target.name]
        if (typeof specifier !== 'string')
          return false
        if (!target.range || specifier.trim() === '*')
          return true
        const range = parseRange(specifier)
        return !range || rangesIntersect(target.range, range)
      })
    })
  })
}

function storeDirectory(snapshot, maxLength) {
  const name = snapshot.replace(/[\\/:*?"<>|#]/g, '+').replace(/\)$/, '').replace(/\)\(|[()]/g, '_')
  if (Buffer.byteLength(name) <= maxLength && name.toLowerCase() === name)
    return name
  return `${name.slice(0, maxLength - 33)}_${hash('sha256', name).slice(0, 32)}`
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

export function checkOverrides(root) {
  const workspace = readFileSync(join(root, 'pnpm-workspace.yaml'), 'utf8')
  const keys = readOverrideKeys(workspace)
  if (!keys.length)
    return []

  const patterns = section(workspace, 'packages')
    .filter(line => line.startsWith('  - '))
    .map(line => unquote(line.slice(4).trim()))
  const includes = patterns.filter(pattern => !pattern.startsWith('!'))
  const exclude = [
    '**/node_modules/**',
    ...patterns.filter(pattern => pattern.startsWith('!')).map(pattern => `${pattern.slice(1)}/package.json`),
  ]
  const paths = globSync(includes.map(pattern => `${pattern.replace(/\/$/, '')}/package.json`), { cwd: root, exclude })
  const manifests = [
    ...new Set(['package.json', ...paths]),
  ].map(path => readJson(join(root, path)))

  const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8').split(/^---\r?$/m).at(-1)
  const modules = join(root, 'node_modules')
  const install = join(modules, '.modules.yaml')
  const { skipped = [], virtualStoreDirMaxLength = 120 } = existsSync(install)
    ? readJson(install)
    : {}
  for (const line of section(lockfile, 'snapshots')) {
    const entry = /^ {2}(\S.*?):(?:\s|$)/.exec(line)
    if (!entry)
      continue
    const snapshot = unquote(entry[1])
    const packageId = snapshot.split('(', 1)[0]
    if (skipped.includes(packageId) || skipped.includes(snapshot))
      continue
    const at = packageId.indexOf('@', 1)
    const name = packageId.slice(0, at)
    const version = packageId.slice(at + 1)
    const dir = storeDirectory(snapshot, virtualStoreDirMaxLength)
    const manifest = readJson(join(modules, '.pnpm', dir, 'node_modules', name, 'package.json'))
    manifests.push({ ...manifest, name, version })
  }

  return staleOverrides(keys, manifests)
}

function main() {
  const stale = checkOverrides(fileURLToPath(new URL('..', import.meta.url)))
  if (!stale.length) {
    console.log('check-overrides: pass.')
    return
  }
  for (const key of stale)
    console.error(`pnpm-workspace.yaml: the override \`${key}\` matches no dependency any more. Remove it.`)
  process.exitCode = 1
}

if (import.meta.main)
  main()
