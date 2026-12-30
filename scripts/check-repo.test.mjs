import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { describe, it } from 'node:test'
import { checkDashboardHtml, checkPackageJson, checkSecretRulesDocumented, checkSecrets, checkSuppressions, checkWorkerConfig, checkWorkflowPermissions, stripComments } from './check-repo.mjs'

describe('checkPackageJson', () => {
  it('passes exact versions and workspace:*', () => {
    assert.deepEqual(checkPackageJson('packages/worker/package.json', {
      dependencies: { 'zod': '4.6.7', '@kioku/cli': 'workspace:*', 'constructor': '1.0.0' },
      devDependencies: { '@cloudflare/vite-plugin': '1.2.3-rc.1+build.7', 'vitest': '1.2.3-rc-hotfix.1' },
      peerDependencies: { '@earendil-works/pi-coding-agent': '*' },
    }), [])
  })

  for (const version of [
    '^4.6.7',
    '~4.6.7',
    '>=4',
    '*',
    'latest',
    '4.x',
    '01.2.3',
    '1.2.3-rc_1',
  ]) {
    it(`refuses the non-exact version ${version}`, () => {
      assert.match(checkPackageJson('packages/cli/package.json', {
        dependencies: { zod: version },
      })[0], /Pin it to an exact version/)
    })
  }

  it('checks the target of an npm alias', () => {
    assert.deepEqual(checkPackageJson('package.json', {
      devDependencies: { 'typescript': 'npm:@typescript/typescript6@6.0.2', 'typescript-7': 'npm:typescript@7.1.2' },
    }), [])
    assert.match(checkPackageJson('package.json', {
      devDependencies: { 'typescript-7': 'npm:typescript@^7.1.2' },
    })[0], /Pin it to an exact version/)
    assert.match(checkPackageJson('package.json', {
      devDependencies: { schema: 'npm:valibot@1.0.0' },
    })[0], /do not add valibot\. Use zod/)
  })

  for (const version of ['workspace:0.0.0', 'workspace:^1']) {
    it(`requires workspace:* in place of ${version}`, () => {
      assert.match(checkPackageJson('packages/worker/package.json', {
        dependencies: { '@kioku/cli': version },
      })[0], /Use `workspace:\*`, the only allowed workspace version/)
    })
  }

  it('checks peer names and allows peer version ranges', () => {
    assert.deepEqual(checkPackageJson('packages/worker/package.json', {
      peerDependencies: { zod: '^4.0.0' },
    }), [])
    assert.match(checkPackageJson('packages/worker/package.json', {
      peerDependencies: { valibot: '^1.0.0' },
    })[0], /do not add valibot\. Use zod/)
  })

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

describe('stripComments', () => {
  it('removes both comment forms and preserves strings and line breaks', () => {
    const source = 'const url = "https://example.com" // comment\nconst text = \'a\\\'/* b */\' /* first\nsecond */\nconst template = `// text`'
    assert.deepEqual(stripComments(source).split('\n').map(line => line.trimEnd()), [
      'const url = "https://example.com"',
      'const text = \'a\\\'/* b */\'',
      '',
      'const template = `// text`',
    ])
  })
})

const vitestConfig = `cloudflareTest({
  remoteBindings: false,
  miniflare: {
    outboundService: 'outbound',
    workers: [{ name: 'outbound', scriptPath: './test/fakes/outbound.mjs' }],
  },
})`

const outboundFake = 'packages/worker/test/fakes/outbound.mjs'

describe('checkWorkerConfig', () => {
  const files = [
    'packages/worker/cloudflare.config.ts',
    'packages/worker/vitest.config.ts',
    'packages/worker/test/a.test.ts',
    outboundFake,
  ]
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

  it('refuses remote bindings even when a comment says they are off', () => {
    const config = {
      'packages/worker/vitest.config.ts': vitestConfig.replace('false,', 'true, // remoteBindings: false'),
    }
    assert.match(checkWorkerConfig(files, read(config))[0], /remoteBindings: false/)
  })

  it('refuses an outbound service specified only in a comment', () => {
    const config = {
      'packages/worker/vitest.config.ts': vitestConfig.replace('outboundService:', '// outboundService:'),
    }
    assert.match(checkWorkerConfig(files, read(config))[0], /outboundService/)
  })

  it('refuses an outbound fake whose scriptPath is missing from the checkout', () => {
    assert.match(checkWorkerConfig(files.filter(file => file !== outboundFake), read({}))[0], /scriptPath.*exists/)
  })

  for (const source of [
    'const token = process.env.CLOUDFLARE_API_TOKEN',
    'const token = process.env["CLOUDFLARE_API_TOKEN"]',
    'const { CLOUDFLARE_API_TOKEN: token } = process.env',
    'import { env } from "node:process"\nconst token = env.CLOUDFLARE_API_TOKEN',
    'const { env } = process\nconst token = env.CLOUDFLARE_API_TOKEN',
  ]) {
    it(`refuses Cloudflare account access in ${JSON.stringify(source)}`, () => {
      assert.match(checkWorkerConfig(files, read({ 'packages/worker/test/a.test.ts': source }))[0], /CLOUDFLARE_\* variable/)
    })
  }

  it('allows account variable names in comments and fake data', () => {
    const fake = { 'packages/worker/test/a.test.ts': '// process.env.CLOUDFLARE_API_TOKEN\nexpect(env).toEqual({ CLOUDFLARE_ACCOUNT_ID: id })' }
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
    assert.deepEqual(checkSecrets(Object.keys(repo), read(repo), ignored), [])
  })

  for (const declaration of [
    'MISSING: bindings.secret(\n  "MISSING",\n),',
    'MISSING:\n  mode !== "production" && bindings.secret(),',
  ]) {
    it(`requires the example entry for ${JSON.stringify(declaration)}`, () => {
      const changed = { ...repo, 'packages/worker/cloudflare.config.ts': `${config}\n${declaration}` }
      assert.match(checkSecrets(Object.keys(changed), read(changed), ignored)[0], /add `MISSING=`/)
    })
  }

  it('does not require commented-out secret declarations', () => {
    const changed = { ...repo, 'packages/worker/cloudflare.config.ts': `${config}\n// MISSING: bindings.secret(),\n/* bindings.secret('OTHER') */` }
    assert.deepEqual(checkSecrets(Object.keys(changed), read(changed), ignored), [])
  })

  it('refuses a secret that the example does not list', () => {
    const failures = checkSecrets(Object.keys(repo), read({ ...repo, 'packages/worker/.dev.vars.example': 'COOKIE_SECRET=\n' }), ignored)
    assert.deepEqual(failures, ['packages/worker/.dev.vars.example: add `BREAK_GLASS_TOKEN=` (or `# BREAK_GLASS_TOKEN=` when it is optional). cloudflare.config.ts declares it as a secret.'])
  })

  it('refuses a .gitignore that lets .dev.vars in', () => {
    assert.match(checkSecrets(Object.keys(repo), read(repo), () => false)[0], /\.dev\.vars must be ignored/)
  })
})

describe('checkDashboardHtml', () => {
  const file = 'packages/dashboard/src/components/notes/NoteBody.vue'

  const scriptFile = 'packages/dashboard/src/components/notes/MarkdownBody.ts'

  const harmlessTemplates = [
    '<component :is="node.tag">{{ node.text }}</component>',
    '<code>v-html=</code>',
    '<p>:innerHTML= is text</p>',
    '<p>.innerHTML= is text</p>',
    '<div .title="title" />',
    '<iframe :src="url" />',
    '<code>v-bind="{ innerHTML: html }"</code>',
    '<p v-bind="{ title: html, details: { innerHTML: html } }" />',
    '<p :details="{ innerHTML: html }" />',
    '<p v-bind="{ [innerHTML]: html }" />',
    `<p title=':innerHTML="x" and v-html="x"'>Text</p>`,
    '<!-- <p :innerHTML="x" /> -->',
  ]
  for (const template of harmlessTemplates) {
    it(`allows ${template}`, () => {
      assert.deepEqual(checkDashboardHtml([file], () => `<template>${template}</template>`), [])
    })
  }

  for (const binding of [
    'v-html',
    ':innerHTML',
    'v-bind:innerHTML',
    ':inner-html',
    'v-bind:inner-html',
    ':outerHTML',
    'V-BIND:OUTER-HTML',
    '.innerHTML',
    '.outerHTML',
    '.inner-html',
    '.outer-html',
    'srcdoc',
    ':srcdoc',
    'v-bind:srcdoc',
    '.srcdoc',
  ]) {
    it(`refuses the ${binding} binding inside a nested template`, () => {
      const source = `<template><template v-if="ok"><p class="sample" ${binding}="x" /></template></template>`
      assert.match(checkDashboardHtml([file], () => source)[0], /do not render HTML from a string/)
    })
  }

  for (const binding of [
    'v-bind="{ innerHTML: html }"',
    'v-bind=\'{ "outerHTML": html }\'',
    'v-bind="{ \'InNeR-HtMl\': html }"',
    'v-bind="{ [\'OUTER-HTML\']: html }"',
    'v-bind="{ [`outerHTML`]: html }"',
    'v-bind="{ innerHTML }"',
    'v-bind="{ srcdoc: html }"',
  ]) {
    it(`refuses ${binding} inside a nested template`, () => {
      const source = `<template><template v-if="ok"><div ${binding} /></template></template>`
      assert.match(checkDashboardHtml([file], () => source)[0], /do not render HTML from a string/)
    })
  }

  for (const sink of [
    'el.innerHTML = html',
    'el.outerHTML = html',
    'el["innerHTML"] = html',
    'el[\'outerHTML\'] = html',
    'el[\'innerHTML\'] += html',
    'el[`innerHTML`] = html',
    'el[`outerHTML`] += html',
    'el.innerHTML ??= html',
    'el.outerHTML **= html',
    'Object.assign(target, { innerHTML: html })',
    'Object.assign(target, { "outerHTML": html })',
    'h("div", { innerHTML: html })',
    'const props = { "outerHTML": html }',
    'props = ({ innerHTML: html } as const)',
    'function render() { return { innerHTML: s } }',
    'h("div", { x: { innerHTML: s } })',
    'const props = { innerHTML }',
    'h("div", { [\'innerHTML\']: html })',
    'const props = { [`outerHTML`]: html }',
    'el.insertAdjacentHTML(\'beforeend\', html)',
    'document.write(html)',
    'el.setHTMLUnsafe(html)',
    'el.setHTML(html)',
    'range.createContextualFragment(html)',
    'new DOMParser().parseFromString(html, "text/html")',
    'parser.parseFromString(html, "text/html")',
  ]) {
    it(`refuses ${sink} in a source file and a Vue script block`, () => {
      assert.match(checkDashboardHtml([scriptFile], () => sink)[0], /do not render HTML from a string/)
      const sfc = `<template><p /></template><script setup lang="ts">${sink}</script>`
      assert.match(checkDashboardHtml([file], () => sfc)[0], /do not render HTML from a string/)
    })
  }

  for (const source of [
    'el.innerHTML === html',
    'el[\'innerHTML\'] === html',
    'el[key] = html',
    'el[`inner` + part] = html',
    'const props = { [key]: html }',
    'type Probe = { "innerHTML": string }',
    'el.innerHTML == html',
    'a === el.innerHTML',
    'interface Probe { innerHTML: string }',
    'type Probe = { innerHTML: string }',
    '(el: { innerHTML: string }) => el.innerHTML.length',
    'const p: { innerHTML: string } = props',
    'const p = props satisfies { innerHTML: string }',
    'const p = props as { innerHTML: string }',
    'JSON.parse(data)',
    'settings.setHtmlTheme(theme)',
    'const sample = "el.innerHTML = s; document.write(s); insertAdjacentHTML(s); h(div, { innerHTML: s })"',
  ]) {
    it(`allows ${source}`, () => {
      assert.deepEqual(checkDashboardHtml([scriptFile], () => source), [])
      assert.deepEqual(checkDashboardHtml([file], () => `<script lang="ts">${source}</script>`), [])
    })
  }

  for (const [extension, source] of [
    ['mts', 'el.innerHTML = s'],
    ['tsx', '<div>{el.innerHTML = s}</div>'],
    ['jsx', '<div>{el.innerHTML = s}</div>'],
  ]) {
    it(`refuses an HTML assignment in a .${extension} file`, () => {
      assert.match(checkDashboardHtml([`packages/dashboard/src/zz.${extension}`], () => source)[0], /do not render HTML from a string/)
    })
  }

  it('ignores the tests, which read outerHTML', () => {
    assert.deepEqual(checkDashboardHtml(['packages/dashboard/test/a.test.ts'], () => 'el.outerHTML = x'), [])
  })
})

it('uses only functions declared in the public TypeScript API', () => {
  const source = readFileSync(new URL('./check-repo.mjs', import.meta.url), 'utf8')
  const { resolve } = createRequire(import.meta.resolve('typescript'))
  const declarations = readFileSync(resolve('@typescript/old/lib/typescript.d.ts'), 'utf8')
  const publicFunctions = new Set(Array.from(declarations.matchAll(/^ {4}function (\w+)(?:\(|<)/gm), match => match[1]))
  const calls = new Set(Array.from(source.matchAll(/\bts\.(\w+)\s*\(/g), match => match[1]))
  assert.deepEqual([...calls].filter(name => !publicFunctions.has(name)), [])
})

describe('checkWorkflowPermissions', () => {
  const file = '.github/workflows/probe.yml'
  const check = yaml => checkWorkflowPermissions([file], () => yaml)
  const job = (steps, permissions = '') => `  build:\n    runs-on: ubuntu-latest\n${permissions}    steps:\n${steps}`
  const checkout = '      - uses: actions/checkout@v7\n'
  const script = '      - run: echo ok\n'

  it('refuses a checkout under workflow permissions that give no contents', () => {
    const failures = check(`permissions:\n  checks: read\njobs:\n${job(checkout)}`)
    assert.equal(failures.length, 1)
    assert.match(failures[0], /the job `build` uses actions\/checkout but its permissions give no `contents`/)
    assert.match(failures[0], /Add `contents: read`/)
  })

  it('refuses a checkout under an empty permissions block', () => {
    assert.equal(check(`permissions: {}\njobs:\n${job(checkout)}`).length, 1)
  })

  it('refuses a checkout when the job permissions drop the contents that the workflow gives', () => {
    assert.equal(check(`permissions:\n  contents: read\njobs:\n${job(checkout, '    permissions:\n      checks: read\n')}`).length, 1)
  })

  it('passes a checkout when the job permissions add contents that the workflow lacks', () => {
    assert.deepEqual(check(`permissions: {}\njobs:\n${job(checkout, '    permissions:\n      contents: read\n')}`), [])
  })

  for (const permissions of [
    'permissions:\n  contents: read\n',
    'permissions:\n  contents: write\n',
    'permissions: read-all\n',
    'permissions: write-all\n',
    '',
  ]) {
    it(`passes a checkout with ${JSON.stringify(permissions)}`, () => {
      assert.deepEqual(check(`${permissions}jobs:\n${job(checkout)}`), [])
    })
  }

  it('passes a job without a checkout under permissions that give no contents', () => {
    assert.deepEqual(check(`permissions:\n  checks: read\njobs:\n${job(script)}`), [])
  })

  it('names each failing job of a workflow and ignores the others', () => {
    const failures = check(`permissions: {}\njobs:\n${job(checkout)}\n  lint:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read\n    steps:\n${checkout}  smoke:\n    runs-on: ubuntu-latest\n    steps:\n${checkout}`)
    assert.deepEqual(failures.map(failure => failure.match(/the job `(\w+)`/)[1]), ['build', 'smoke'])
  })

  it('reads only the workflow files', () => {
    assert.deepEqual(checkWorkflowPermissions(['.github/dependabot.yml', 'docs/workflow.yml'], () => {
      throw new Error('read')
    }), [])
  })
})

describe('checkSuppressions', () => {
  const read = () => ''

  it('passes when the suppressions file is absent', () => {
    assert.deepEqual(checkSuppressions(['packages/worker/src/vault.ts'], read), [])
  })

  it('refuses a suppressions baseline', () => {
    assert.deepEqual(checkSuppressions(['eslint-suppressions.json'], read), ['eslint-suppressions.json: do not suppress narrative comments. Delete the comment, encode the constraint in the code, or keep a comment with a source URL, then delete this file.'])
  })

  it('refuses a suppressions baseline outside the repository root', () => {
    assert.deepEqual(checkSuppressions(['packages/worker/eslint-suppressions.json'], read), ['packages/worker/eslint-suppressions.json: do not suppress narrative comments. Delete the comment, encode the constraint in the code, or keep a comment with a source URL, then delete this file.'])
  })

  const refusal = (file, flag) => `${file}: do not pass ${flag}. Fix each ESLint error at its line instead of suppressing it.`
  const suppressionFlags = ['--suppressions-location', '--suppress-all', '--suppress-rule']

  for (const flag of suppressionFlags) {
    for (const [file, source] of [
      [
        'package.json',
        JSON.stringify({
          scripts: { lint: `eslint . ${flag}` },
        }),
      ],
      ['.github/workflows/ci.yml', `jobs:\n  check:\n    steps:\n      - run: eslint . ${flag}\n`],
      ['.github/workflows/ci.yaml', `jobs:\n  check:\n    steps:\n      - run: eslint . ${flag}\n`],
      ['.github/actions/lint/action.yml', `runs:\n  using: composite\n  steps:\n    - run: eslint . ${flag}\n      shell: bash\n`],
      ['mise.toml', `[tasks.lint]\nrun = "eslint . ${flag}"\n`],
      ['scripts/lint.mjs', `execFileSync('eslint', ['.', '${flag}'])\n`],
      ['scripts/lint.sh', `eslint . ${flag}\n`],
    ]) {
      it(`refuses ${flag} in ${file}`, () => {
        assert.deepEqual(checkSuppressions([file], () => source), [
          refusal(file, flag),
        ])
      })
    }

    for (const [form, source] of [
      ['with =value', `eslint . ${flag}=value\n`],
      ['after a line continuation', `eslint . \\\n${flag}\n`],
      ['before a line continuation', `eslint . ${flag}\\\n  value\n`],
      ['in a YAML comment', `# eslint ${flag}\njobs: {}\n`],
    ]) {
      it(`refuses ${flag} ${form}`, () => {
        assert.deepEqual(checkSuppressions(['.github/workflows/ci.yml'], () => source), [
          refusal('.github/workflows/ci.yml', flag),
        ])
      })
    }

    it(`passes a longer flag name that starts with ${flag}`, () => {
      assert.deepEqual(checkSuppressions(['scripts/lint.sh'], () => `lint ${flag}-x ${flag}s ${flag}_x\n`), [])
    })

    it(`passes ${flag} in Markdown`, () => {
      assert.deepEqual(checkSuppressions(['docs/lint.md'], () => `eslint . ${flag}\n`), [])
    })
  }

  it('names each flag of a file once', () => {
    assert.deepEqual(
      checkSuppressions(['scripts/lint.sh'], () => 'eslint . --suppress-all --suppressions-location a.json\neslint docs --suppress-all\n'),
      [
        refusal('scripts/lint.sh', '--suppress-all'),
        refusal('scripts/lint.sh', '--suppressions-location'),
      ],
    )
  })

  it('passes ESLint flags that create no baseline', () => {
    assert.deepEqual(checkSuppressions(['package.json'], () => 'eslint . --fix --prune-suppressions --pass-on-unpruned-suppressions'), [])
  })

  const rule = 'kioku/no-narrative-comment'
  const plugin = 'eslint-comments'
  for (const directive of [
    `/* eslint-disable ${rule} */`,
    `/* eslint-disable\n  no-console,\n  ${rule}\n*/`,
    `// eslint-disable-next-line ${rule}`,
    `const x = 1 // eslint-disable-line ${rule}`,
    `/* eslint ${rule}: "off" */`,
    `/* eslint-disable ${plugin}/no-unlimited-disable */\n/* eslint-disable */`,
    `<!-- eslint-disable ${rule} -->`,
    `<!-- eslint-disable ${rule} -- a > b -->`,
    `<!-- eslint-disable ${rule} --!>`,
    `<! eslint-disable ${rule}>`,
  ]) {
    it(`refuses the directive ${JSON.stringify(directive)}`, () => {
      assert.deepEqual(checkSuppressions(['packages/worker/src/vault.ts'], () => `${directive}\n// Builds the tree.\n`), ['packages/worker/src/vault.ts: do not turn off kioku/no-narrative-comment or an eslint-comments rule in a comment. Delete the narrative comment, or give it a source URL.'])
    })
  }

  it('refuses the directive in the files of this check', () => {
    for (const file of ['scripts/check-repo.mjs', 'scripts/check-repo.test.mjs'])
      assert.equal(checkSuppressions([file], () => `/* eslint-disable ${rule} */\n// Builds the tree.\n`).length, 1, file)
  })

  const vueFile = 'packages/dashboard/src/App.vue'
  const template = content => `<template>\n  ${content}\n  <p>x</p>\n</template>\n`

  for (const directive of [
    '<!-- eslint-disable -->',
    '<!--eslint-disable-->',
    '<!-- eslint-disable , -->',
    '<!-- eslint-disable-next-line -->',
    '<!-- eslint-disable-line -->',
    '<!-- eslint-disable -- a > b -->',
    '<!--\n  eslint-disable\n-->',
    '<!-- eslint-disable --!>',
    '<!-- eslint-disable-next-line --!>',
    '<!-- eslint-disable -- a > b --!>',
    '<!-- eslint-disable --!> <!-- vue/no-v-html -->',
    '<! eslint-disable>',
    '<!eslint-disable-next-line>',
    '</ eslint-disable >',
    '/* eslint <!-- eslint-disable --> */',
    '<p>{{ /* eslint-disable */ x }}</p>',
    '<p>{{ /* eslint-disable*/ x }}</p>',
  ]) {
    it(`refuses ${JSON.stringify(directive)} in a Vue template, because it names no rule`, () => {
      assert.deepEqual(checkSuppressions([vueFile], () => template(directive)), [`${vueFile}: name the rule in each eslint-disable comment, as in \`<!-- eslint-disable-next-line <rule> -->\`. A comment without a rule name turns off every rule.`])
    })
  }

  for (const directive of [
    '<!-- eslint-disable vue/no-v-html -->',
    '<!-- eslint-disable-next-line vue/no-v-html -- a > b -->',
    '<!-- eslint-disable vue/no-v-html --!>',
    '<! eslint-disable vue/no-v-html>',
    '<p>{{ /* eslint-disable vue/no-v-html */ x }}</p>',
  ]) {
    it(`allows ${JSON.stringify(directive)} in a Vue template`, () => {
      assert.deepEqual(checkSuppressions([vueFile], () => template(directive)), [])
    })
  }

  const script = content => `<script setup lang="ts">\n${content}\nconst x = 1\n</script>\n`

  for (const directive of [
    '// eslint-disable-next-line',
    '// eslint-disable-next-line -- a reason',
    '/* eslint-disable */',
    '/* eslint-disable-next-line */',
  ]) {
    it(`refuses ${JSON.stringify(directive)} in the script of a Vue file, because it names no rule`, () => {
      assert.deepEqual(checkSuppressions([vueFile], () => script(directive)), [`${vueFile}: name the rule in each eslint-disable comment, as in \`<!-- eslint-disable-next-line <rule> -->\`. A comment without a rule name turns off every rule.`])
    })
  }

  for (const directive of [
    '// eslint-disable-next-line no-alert',
    '/* eslint-disable no-alert */',
  ]) {
    it(`allows ${JSON.stringify(directive)} in the script of a Vue file`, () => {
      assert.deepEqual(checkSuppressions([vueFile], () => script(directive)), [])
    })
  }

  it('allows a directive for another rule', () => {
    assert.deepEqual(checkSuppressions(['packages/worker/src/vault.ts'], () => '// eslint-disable-next-line no-control-regex -- git refuses it\n'), [])
  })
})

describe('checkSecretRulesDocumented', () => {
  const rules = `export const SECRET_RULES = [\n  {\n    id: 'github-pat',\n  },\n  {\n    id: 'npm-token',\n  },\n]`
  const doc = '## Rules\n\n| Rule id | Finds |\n| --- | --- |\n| `github-pat` | `ghp_` tokens |\n| `npm-token` | `npm_` tokens |\n'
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

  it('refuses a rule moved from the Rules table to another section', () => {
    const row = '| `npm-token` | `npm_` tokens |\n'
    const files = {
      'docs/secret-scanning.md': `${doc.replace(row, '')}\n## Other\n\n| Rule id | Finds |\n| --- | --- |\n${row}`,
    }
    assert.match(checkSecretRulesDocumented(read(files))[0], /add a row for the secret rule `npm-token`/)
  })

  it('ignores other tables, even within the Rules section', () => {
    const files = { 'docs/secret-scanning.md': `${doc}\n### Examples\n\n| Input | Meaning |\n| --- | --- |\n| \`other\` | Unrelated |\n` }
    assert.deepEqual(checkSecretRulesDocumented(read(files)), [])
  })

  it('refuses a row without a rule', () => {
    const files = {
      'packages/worker/src/secrets/rules.ts': rules.replace(/id: 'npm-token'/, 'id: \'other\''),
    }
    assert.match(checkSecretRulesDocumented(read(files)).join('\n'), /lists `npm-token`, but SECRET_RULES/)
  })
})

function scratchRepo(t) {
  const root = mkdtempSync(path.resolve(import.meta.dirname, '../node_modules/check-repo-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const write = (file, contents) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), contents)
  }
  mkdirSync(path.join(root, 'scripts'))
  copyFileSync(new URL('./check-repo.mjs', import.meta.url), path.join(root, 'scripts/check-repo.mjs'))
  write('packages/worker/cloudflare.config.ts', 'const env = { SAMPLE: bindings.secret() }')
  write('packages/worker/vitest.config.ts', vitestConfig)
  write(outboundFake, '')
  write('packages/worker/.dev.vars.example', 'SAMPLE=\n')
  write('.gitignore', '.dev.vars\n.dev.vars.*\n!.dev.vars.example\n')
  write('packages/worker/src/secrets/rules.ts', 'export const SECRET_RULES = []\n')
  write('docs/secret-scanning.md', '## Rules\n')
  const git = (...args) => execFileSync('git', args, { cwd: root })
  git('init', '--quiet')
  git('add', '.gitignore', 'docs', 'packages', 'scripts')
  return {
    write,
    remove: file => rmSync(path.join(root, file)),
    git,
    check: () => spawnSync(process.execPath, ['scripts/check-repo.mjs'], { cwd: root, encoding: 'utf8' }),
  }
}

describe('check-repo CLI', () => {
  it('checks a tracked Vue file with a non-ASCII path', (t) => {
    const repo = scratchRepo(t)
    const file = 'packages/dashboard/src/Révision.vue'
    repo.write(file, '<template><div v-html="html" /></template>')
    repo.git('add', file)
    const result = repo.check()
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Révision\.vue: do not render HTML from a string/)
  })

  for (const [file, message] of [
    ['packages/worker/cloudflare.config.ts', 'packages/worker/cloudflare.config.ts is missing. It is the only Worker configuration.'],
    ['packages/worker/vitest.config.ts', 'packages/worker/vitest.config.ts is missing. It configures Worker tests to run without a Cloudflare account or network access.'],
    ['packages/worker/.dev.vars.example', 'packages/worker/.dev.vars.example is missing. It lists the secret names that cloudflare.config.ts declares; add it with one `NAME=` line per secret.'],
  ]) {
    it(`reports a missing ${file} without reading it`, (t) => {
      const repo = scratchRepo(t)
      repo.remove(file)
      const result = repo.check()
      assert.equal(result.status, 1)
      assert.equal(result.stderr.trim(), `${message}\n\ncheck-repo: 1 failures.`)
    })
  }

  for (const [file, source] of [
    ['.github/workflows/lint.yaml', 'jobs:\n  check:\n    steps:\n      - run: eslint . --suppress-all\n'],
    ['scripts/lint.mjs', 'execFileSync(\'eslint\', [\'.\', \'--suppress-all\'])\n'],
  ]) {
    it(`refuses an ESLint suppression flag in ${file}`, (t) => {
      const repo = scratchRepo(t)
      repo.write(file, source)
      const result = repo.check()
      assert.equal(result.status, 1)
      assert.equal(result.stderr.trim(), `${file}: do not pass --suppress-all. Fix each ESLint error at its line instead of suppressing it.\n\ncheck-repo: 1 failures.`)
    })
  }

  it('accepts an ignore rule from a tracked .gitignore and rejects a local exclude', (t) => {
    const repo = scratchRepo(t)
    const allowed = repo.check()
    assert.equal(allowed.status, 0, allowed.stderr)
    repo.write('.gitignore', '')
    repo.write('.git/info/exclude', '.dev.vars\n.dev.vars.*\n!.dev.vars.example\n')
    const result = repo.check()
    assert.equal(result.status, 1)
    assert.match(result.stderr, /\.gitignore: packages\/worker\/\.dev\.vars must be ignored/)
  })
})
