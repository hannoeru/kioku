import { describe, it } from 'node:test'
import { RuleTester } from 'eslint'
import kioku from './eslint-rules.mjs'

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
