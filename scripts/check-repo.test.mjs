import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { checkDashboardHtml, checkPackageJson, checkSecretRulesDocumented, checkSecrets, checkWorkerConfig } from './check-repo.mjs'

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

const vitestConfig = 'cloudflareTest({ remoteBindings: false, miniflare: { outboundService: \'outbound\' } })'

describe('checkWorkerConfig', () => {
  const files = ['packages/worker/cloudflare.config.ts', 'packages/worker/vitest.config.ts', 'packages/worker/test/a.test.ts']
  const read = overrides => file => overrides[file] ?? (file.endsWith('vitest.config.ts')
    ? vitestConfig
    : '')

  it('passes the worker as it is', () => {
    assert.deepEqual(checkWorkerConfig(files, read({})), [])
  })

  it('refuses a Wrangler configuration file', () => {
    assert.match(checkWorkerConfig([...files, 'packages/worker/wrangler.jsonc'], read({}))[0], /Wrangler/)
  })

  it('refuses a missing cloudflare.config.ts', () => {
    assert.match(checkWorkerConfig(files.slice(1), read({}))[0], /cloudflare\.config\.ts is missing/)
  })

  it('refuses remote bindings in tests', () => {
    const config = {
      'packages/worker/vitest.config.ts': vitestConfig.replace('false', 'true'),
    }
    assert.match(checkWorkerConfig(files, read(config))[0], /remoteBindings: false/)
  })

  it('refuses tests that can reach the network', () => {
    const config = { 'packages/worker/vitest.config.ts': 'cloudflareTest({ remoteBindings: false })' }
    assert.match(checkWorkerConfig(files, read(config))[0], /outboundService/)
  })

  it('refuses a test that reads a Cloudflare account variable', () => {
    const test = { 'packages/worker/test/a.test.ts': 'const token = process.env.CLOUDFLARE_API_TOKEN' }
    assert.match(checkWorkerConfig(files, read(test))[0], /CLOUDFLARE_\* variable/)
    const fake = { 'packages/worker/test/a.test.ts': 'expect(env).toEqual({ CLOUDFLARE_ACCOUNT_ID: id })' }
    assert.deepEqual(checkWorkerConfig(files, read(fake)), [])
  })
})

describe('checkSecrets', () => {
  const config = 'COOKIE_SECRET: bindings.secret(),\nBREAK_GLASS_TOKEN: mode !== \'production\' && bindings.secret(),\nAI: bindings.ai(),'
  const example = 'COOKIE_SECRET=\n# BREAK_GLASS_TOKEN=\n'
  const read = files => file => files[file]
  const ignored = file => file !== 'packages/worker/.dev.vars.example'
  const repo = { 'packages/worker/cloudflare.config.ts': config, 'packages/worker/.dev.vars.example': example }

  it('passes when the example lists every declared secret', () => {
    assert.deepEqual(checkSecrets(read(repo), ignored), [])
  })

  it('refuses a secret that the example does not list', () => {
    const failures = checkSecrets(read({ ...repo, 'packages/worker/.dev.vars.example': 'COOKIE_SECRET=\n' }), ignored)
    assert.deepEqual(failures, ['packages/worker/.dev.vars.example: add `BREAK_GLASS_TOKEN=` (or `# BREAK_GLASS_TOKEN=` when it is optional). cloudflare.config.ts declares it as a secret.'])
  })

  it('refuses a .gitignore that lets .dev.vars in', () => {
    assert.match(checkSecrets(read(repo), () => false)[0], /\.dev\.vars must be ignored/)
  })
})

describe('checkDashboardHtml', () => {
  const file = 'packages/dashboard/src/components/notes/NoteBody.vue'

  it('passes a component that renders the syntax tree', () => {
    assert.deepEqual(checkDashboardHtml([file], () => '<component :is="node.tag">{{ node.text }}</component>'), [])
  })

  for (const sink of ['<div v-html="html" />', 'el.innerHTML = html', 'el.insertAdjacentHTML(\'beforeend\', html)']) {
    it(`refuses ${sink}`, () => {
      assert.match(checkDashboardHtml([file], () => sink)[0], /do not render HTML from a string/)
    })
  }

  it('ignores the tests, which read outerHTML', () => {
    assert.deepEqual(checkDashboardHtml(['packages/dashboard/test/a.test.ts'], () => 'el.outerHTML = x'), [])
  })
})

describe('checkSecretRulesDocumented', () => {
  const rules = `export const SECRET_RULES = [\n  {\n    id: 'github-pat',\n  },\n  {\n    id: 'npm-token',\n  },\n]`
  const doc = '| Rule id | Finds |\n| --- | --- |\n| `github-pat` | `ghp_` tokens |\n| `npm-token` | `npm_` tokens |\n'
  const read = (files = {}) => file => files[file] ?? (file.endsWith('rules.ts')
    ? rules
    : doc)

  it('passes when the table lists every rule', () => {
    assert.deepEqual(checkSecretRulesDocumented(read()), [])
  })

  it('refuses a rule without a row', () => {
    const files = {
      'docs/secret-scanning.md': doc.replace(/^\| `npm-token`.*\n/m, ''),
    }
    assert.deepEqual(checkSecretRulesDocumented(read(files)), ['docs/secret-scanning.md: add a row for the secret rule `npm-token` to the table in "Rules".'])
  })

  it('refuses a row without a rule', () => {
    const files = {
      'packages/worker/src/secrets/rules.ts': rules.replace(/id: 'npm-token'/, 'id: \'other\''),
    }
    assert.match(checkSecretRulesDocumented(read(files)).join('\n'), /lists `npm-token`, but SECRET_RULES/)
  })
})
