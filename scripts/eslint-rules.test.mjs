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
