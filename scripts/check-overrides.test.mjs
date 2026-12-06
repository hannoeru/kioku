import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkOverrides, readOverrideKeys } from './check-overrides.mjs'
import { parseRange, rangesIntersect } from './semver-range.mjs'

test('reads quoted and unquoted override keys up to a blank line or dedent', () => {
  assert.deepEqual(readOverrideKeys(`overrides:
  plain@<2.0.0: 2.0.0
  '@scope/parent>child:peer': 3.0.0
  "second@>=1.0.0 <2.0.0": 2.0.0

  ignored: 1.0.0
`), ['plain@<2.0.0', '@scope/parent>child:peer', 'second@>=1.0.0 <2.0.0'])
  assert.deepEqual(readOverrideKeys('overrides:\n  plain: 1.0.0\npackages:\n  - packages/*\n'), ['plain'])
})

const rangeCases = [
  ['^11.0.5', '>=11.0.0 <11.0.7', true],
  ['^11.1.0', '>=11.0.0 <11.0.7', false],
  ['8.21.0', '>=8.0.0 <8.23.0', true],
  ['^8.23.0', '>=8.0.0 <8.23.0', false],
  ['1.x', '>=1.5.0', true],
  ['<7.1.0', '^7.0.0', true],
  ['<7.1.0', '7.1.2', false],
  ['1.2.3 - 2.3.4', '= 2.3.4', true],
  ['1.2 - 2.3', '2.4.0', false],
  ['1.0.0 || ~2.3.4', '2.3.7', true],
  ['1 || ~2.3', '2.4.0', false],
  ['>1.0.0 <1.0.1', '*', false],
  ['<=1.2', '1.3.0', false],
  ['>1.2', '1.3.X', true],
  ['^0.0.2', '0.0.3', false],
  ['^0.0', '0.0.3', true],
  ['~0', '0.9.0', true],
  ['2.*', '2.0.0-rc.1+build', true],
]

for (const [a, b, expected] of rangeCases) {
  test(`ranges ${a} and ${b} ${expected ? 'intersect' : 'are disjoint'}`, () => {
    assert.equal(rangesIntersect(parseRange(a), parseRange(b)), expected)
    assert.equal(rangesIntersect(parseRange(b), parseRange(a)), expected)
  })
}

test('reports non-semver specifiers as unsupported ranges', () => {
  for (const specifier of [
    'workspace:*',
    'catalog:',
    'npm:child@^2',
    'https://example.com/child.tgz',
    'latest',
  ])
    assert.equal(parseRange(specifier), null)
})

function writeFixture(t, selector) {
  const root = mkdtempSync(join(tmpdir(), 'check-overrides-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = {
    'package.json': JSON.stringify({ name: 'root', version: '1.0.0' }),
    'pnpm-workspace.yaml': `packages:\n  - packages/*\n\noverrides:\n  '${selector}': 3.0.0\n`,
    'pnpm-lock.yaml': `snapshots:
  uninstalled-tool@1.0.0: {}
---
lockfileVersion: '9.0'

snapshots:
  '@scope/parent@1.2.3(peer@2.0.0)':
    dependencies:
      child: 3.0.0
  child@3.0.0: {}
`,
    'packages/app/package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      devDependencies: { dev: '^2' },
    }),
    'node_modules/.pnpm/@scope+parent@1.2.3_peer@2.0.0/node_modules/@scope/parent/package.json': JSON.stringify({
      dependencies: { child: '^1.2.0' },
      optionalDependencies: { other: 'catalog:' },
    }),
    'node_modules/.pnpm/child@3.0.0/node_modules/child/package.json': JSON.stringify({
      peerDependencies: { peer: '*' },
    }),
    'node_modules/.pnpm/old@1.0.0/node_modules/old/package.json': JSON.stringify({
      dependencies: { removed: '1.0.0' },
    }),
  }
  for (const [path, content] of Object.entries(files)) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }
  return root
}

const overrideCases = [
  ['child@<2', true],
  ['child@>=2', false],
  ['removed', false],
  ['@scope/parent>child', true],
  ['@scope/parent>removed', false],
  ['@scope/parent@>=1 <2>child@>=1.5:peer', true],
  ['@scope/parent@^2>child', false],
  ['@scope/parent@^1>child@^2', false],
  ['child', true],
  ['other@^9', true],
  ['peer@^9', true],
  ['app@1.0.0>dev@2', true],
]

for (const [selector, live] of overrideCases) {
  test(`override ${selector} is ${live ? 'live' : 'stale'}`, (t) => {
    assert.deepEqual(checkOverrides(writeFixture(t, selector)), live
      ? []
      : [selector])
  })
}

test('all repository overrides match installed dependency declarations', () => {
  const script = fileURLToPath(new URL('./check-overrides.mjs', import.meta.url))
  assert.equal(execFileSync(process.execPath, [script], { encoding: 'utf8' }), 'check-overrides: pass.\n')
})
