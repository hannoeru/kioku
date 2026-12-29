import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ESLint, RuleTester } from 'eslint'
import kioku from './eslint-rules.mjs'

it('requires the comment rule in linted source files', async () => {
  const eslint = new ESLint()
  for (const file of [
    'integrations/pi/index.ts',
    'scripts/check-repo.mjs',
    'packages/worker/src/vault.ts',
    'packages/dashboard/src/App.vue',
  ]) {
    const config = await eslint.calculateConfigForFile(file)
    assert.equal(config.rules['kioku/no-narrative-comment']?.[0], 2, file)
  }
  const markdown = await eslint.calculateConfigForFile('docs/secret-scanning.md/0.ts')
  assert.equal(markdown?.rules?.['kioku/no-narrative-comment'], undefined, 'docs/secret-scanning.md/0.ts')
})

it('refuses a RegExp built from a string in a Vue file', async () => {
  const eslint = new ESLint()
  const config = await eslint.calculateConfigForFile('packages/dashboard/src/App.vue')
  assert.equal(config.rules['no-restricted-syntax']?.[0], 2, 'packages/dashboard/src/App.vue')
  assert.equal(config.rules['vue/no-restricted-syntax']?.[0], 2, 'packages/dashboard/src/App.vue')
  const [script] = await eslint.lintText('<script setup lang="ts">\nconst pattern = "a+"\nconst re = new RegExp(pattern)\n</script>\n\n<template>\n  <p>{{ re }}</p>\n</template>\n', { filePath: 'packages/dashboard/src/Probe.vue' })
  assert.equal(script.messages.some(message => message.ruleId === 'no-restricted-syntax'), true)
  const [template] = await eslint.lintText('<script setup lang="ts">\nconst p = \'a+\'\n</script>\n\n<template>\n  <p :title="String(new RegExp(p))">\n    x\n  </p>\n</template>\n', { filePath: 'packages/dashboard/src/Probe.vue' })
  assert.equal(template.messages.some(message => message.ruleId === 'vue/no-restricted-syntax'), true)
})

it('keeps no-alert on Vue files except the editor confirm', async () => {
  const eslint = new ESLint()
  const app = await eslint.calculateConfigForFile('packages/dashboard/src/App.vue')
  const edit = await eslint.calculateConfigForFile('packages/dashboard/src/pages/note/edit.vue')
  assert.equal(app.rules['no-alert']?.[0], 2, 'packages/dashboard/src/App.vue')
  assert.equal(edit.rules['no-alert']?.[0] ?? 0, 0, 'packages/dashboard/src/pages/note/edit.vue')
  const [alert] = await eslint.lintText('<script setup lang="ts">\nconst ready = true\n</script>\n\n<template>\n  <button @click="alert(1)">\n    {{ ready }}\n  </button>\n</template>\n', { filePath: 'packages/dashboard/src/Probe.vue' })
  assert.equal(alert.messages.some(message => message.ruleId === 'vue/no-restricted-syntax'), true)
  const [confirm] = await eslint.lintText('<script setup lang="ts">\nconst ready = true\n</script>\n\n<template>\n  <button @click="window.confirm(\'Leave?\')">\n    {{ ready }}\n  </button>\n</template>\n', { filePath: 'packages/dashboard/src/pages/note/edit.vue' })
  assert.equal(confirm.messages.some(message => message.ruleId === 'vue/no-restricted-syntax'), false)
  const [editAlert] = await eslint.lintText('<script setup lang="ts">\nconst ready = true\n</script>\n\n<template>\n  <button @click="alert(1)">\n    {{ ready }}\n  </button>\n</template>\n', { filePath: 'packages/dashboard/src/pages/note/edit.vue' })
  assert.equal(editAlert.messages.some(message => message.ruleId === 'vue/no-restricted-syntax'), true)
})

it('reports a narrative comment in a Vue script and a Vue template', async () => {
  const eslint = new ESLint()
  const [script] = await eslint.lintText('<script setup lang="ts">\n// Builds the tree.\nconst ready = true\n</script>\n\n<template>\n  <p>{{ ready }}</p>\n</template>\n', { filePath: 'packages/dashboard/src/Probe.vue' })
  assert.equal(script.messages.some(message => message.ruleId === 'kioku/no-narrative-comment'), true)
  const [template] = await eslint.lintText('<script setup lang="ts">\nconst ready = true\n</script>\n\n<template>\n  <!-- Builds the tree. -->\n  <p>{{ ready }}</p>\n</template>\n', { filePath: 'packages/dashboard/src/Probe.vue' })
  assert.equal(template.messages.some(message => message.ruleId === 'kioku/no-narrative-comment'), true)
})

it('keeps generated files and the suppressions file outside ESLint', async () => {
  const eslint = new ESLint()
  for (const file of [
    'packages/dashboard/auto-imports.d.ts',
    'packages/dashboard/components.d.ts',
    'packages/worker/.cloudflare/dashboard-types/example.d.ts',
    'node_modules/example/index.js',
    'eslint-suppressions.json',
  ]) {
    assert.equal(await eslint.isPathIgnored(file), true, file)
  }
})

RuleTester.describe = describe
RuleTester.it = it

const ruleTester = new RuleTester({
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
})

const elapsed = `it('x', () => {
  const started = Date.now()
  expect(Date.now() - started).toBeLessThan(500)
})`

function suite(predicate, receiver = 'describe') {
  return `${receiver}.runIf(${predicate})('bench', () => {\n${elapsed}\n})`
}

const invalid = [
  { messageId: 'elapsed' },
]

ruleTester.run('no-elapsed-time', kioku.rules['no-elapsed-time'], {
  valid: [
    suite(`import.meta.env.MODE === 'bench'`),
    `const DAY_MS = 86_400_000\nconst since = Date.now() - DAY_MS`,
    `const dayMs = 86_400_000\nvi.setSystemTime(Date.now() + dayMs)`,
  ],
  invalid: [
    { code: elapsed, errors: invalid },
    {
      code: suite(`import.meta.env.MODE === 'bench' || import.meta.env.MODE === 'test'`),
      errors: invalid,
    },
    {
      code: suite(`import.meta.env.MODE !== 'bench'`),
      errors: invalid,
    },
    {
      code: suite(`!(import.meta.env.MODE === 'bench')`),
      errors: invalid,
    },
    {
      code: suite(`import.meta.env.MODE === \`bench\``),
      errors: invalid,
    },
    {
      code: suite(`import.meta.env.MODE === 'bench'`, 'foo'),
      errors: invalid,
    },
    {
      code: suite(`process.env.MODE === 'bench'`),
      errors: invalid,
    },
  ],
})

const narrative = [
  { messageId: 'narrative' },
]

ruleTester.run('no-narrative-comment', kioku.rules['no-narrative-comment'], {
  valid: [
    `// See https://developers.cloudflare.com/queues/platform/limits/\nconst max = 100`,
    `// eslint-disable-next-line no-console\nconsole.log(1)`,
    `console.log(1) // eslint-disable-line no-console`,
    `/* eslint-disable no-console */\nconsole.log(1)\n/* eslint-enable no-console */`,
    `// @ts-check\nconst x = 1`,
    `// @ts-expect-error the stub has no type\nconst x = y`,
    `// @ts-ignore\nconst x = y`,
    `// @ts-nocheck\nconst x = y`,
    `// @vitest-environment happy-dom\nexport {}`,
    `/// <reference types="vite/client" />\nexport {}`,
    `///<reference types="vite/client" />\nexport {}`,
    `///  \t<reference types="vite/client" />\nexport {}`,
    `// SPDX-License-Identifier: MIT\nexport {}`,
    `/* @license MIT */\nexport {}`,
    `/* Copyright (c) 2026 Example */\nexport {}`,
    `// TODO(#42) drop this after the migration\nconst x = 1`,
    `const x = /* #__PURE__ */ make()`,
  ],
  invalid: [
    { code: `// Subfolders come before notes.\nexpect(1).toBe(1)`, errors: narrative },
    { code: `/* Builds the tree. */\nfunction build() {}`, errors: narrative },
    { code: `// TODO: fix later\nconst x = 1`, errors: narrative },
    { code: `// This comment mentions eslint-disable.\nconst x = 1`, errors: narrative },
  ],
})
