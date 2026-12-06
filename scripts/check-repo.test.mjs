import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkPackageJson } from './check-repo.mjs'

describe('checkPackageJson', () => {
  it('passes exact versions and workspace:*', () => {
    assert.deepEqual(checkPackageJson('packages/worker/package.json', {
      dependencies: { 'zod': '4.6.7', '@kioku/cli': 'workspace:*' },
      devDependencies: { '@cloudflare/vite-plugin': '2.0.0-rc.7' },
      peerDependencies: { '@earendil-works/pi-coding-agent': '*' },
    }), [])
  })

  for (const version of [
    '^4.6.7',
    '~4.6.7',
    '>=4',
    '*',
    'latest',
    'workspace:^',
    '4.x',
  ]) {
    it(`refuses the range ${version}`, () => {
      assert.match(checkPackageJson('packages/cli/package.json', {
        dependencies: { zod: version },
      })[0], /Pin it to an exact version/)
    })
  }

  it('refuses @types/node outside the Node packages', () => {
    assert.match(checkPackageJson('packages/worker/package.json', {
      devDependencies: { '@types/node': '26.6.11' },
    })[0], /@types\/node goes only/)
    assert.deepEqual(checkPackageJson('packages/cli/package.json', {
      devDependencies: { '@types/node': '26.6.11' },
    }), [])
  })

  for (const [name, replacement] of [
    ['valibot', /zod/],
    ['agents', /createMcpHandler/],
    ['@cloudflare/vitest-pool-workers', /@cloudflare\/vitest-plugin/],
    ['wrangler', /cloudflare\.config\.ts/],
  ]) {
    it(`refuses ${name} and names the replacement`, () => {
      assert.match(checkPackageJson('packages/worker/package.json', {
        devDependencies: { [name]: '1.0.0' },
      })[0], replacement)
    })
  }
})
