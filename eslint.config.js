import antfu from '@antfu/eslint-config'
import kioku from './scripts/eslint-rules.mjs'

const antfuRestrictedSyntax = ['TSEnumDeclaration[const=true]', 'TSExportAssignment']

const regExpFromString = {
  selector: ':matches(NewExpression, CallExpression)[callee.name=\'RegExp\'][arguments.0.type!=\'Literal\']',
  message: 'Do not build a RegExp from a string. A pattern built from caller input can backtrack for minutes and block the vault (see globMatcher in packages/worker/src/vault/read.ts). Write a regex literal, which regexp/no-super-linear-backtracking checks, or match by hand like globMatcher.',
}

const directToolRegistration = {
  selector: 'CallExpression[callee.property.name=\'registerTool\']',
  message: 'Register an MCP tool with registerTool(server, ...) from packages/worker/src/mcp/tool.ts. It keeps only the keys of the output schema in structuredContent, so a new vault field cannot leak into MCP output.',
}

const durableObjectAbort = {
  selector: 'CallExpression[callee.property.name=\'abort\']',
  message: 'Do not abort a Durable Object in a test: workerd on Linux logs each abort as an uncaught outputGateBroken exception. Reset the vault with emptyVault() from packages/worker/test/fixtures/vault.ts.',
}

const handWrittenContractEnum = {
  selector: 'CallExpression[callee.property.name=\'enum\'][arguments.0.type=\'ArrayExpression\']',
  message: 'Do not spell enum values by hand in the API contract. Import the tuple from vault/inputs.ts or vault/model.ts (or the module that owns the value, such as auth/scopes.ts) and pass it to z.enum, so the contract and the vault accept the same values.',
}

const vueRestrictedDefaults = ['DebuggerStatement', 'LabeledStatement', 'WithStatement']

function dialogCalls(name) {
  return [
    {
      selector: `CallExpression[callee.name='${name}']`,
      message: `Do not call ${name}(). Use a visible control instead of a browser dialog.`,
    },
    {
      selector: `CallExpression[callee.object.name='window'][callee.property.name='${name}']`,
      message: `Do not call window.${name}(). Use a visible control instead of a browser dialog.`,
    },
  ]
}

const vueDialogCalls = [
  ...dialogCalls('alert'),
  ...dialogCalls('confirm'),
  ...dialogCalls('prompt'),
]
const vueDialogCallsExceptConfirm = [
  ...dialogCalls('alert'),
  ...dialogCalls('prompt'),
]

export default antfu({
  vue: true,
  ignores: [
    '**/worker-configuration.d.ts',
    'eslint-suppressions.json',
    '!.agents',
    '!.agents/**',
  ],
}, {
  files: ['packages/eval/src/main.ts'],
  rules: {
    'no-console': 'off',
    'antfu/no-top-level-await': 'off',
  },
}, {
  files: ['packages/*/src/**/*.{ts,vue}'],
  rules: {
    'no-restricted-syntax': ['error', ...antfuRestrictedSyntax, regExpFromString],
  },
}, {
  files: ['packages/worker/src/**/*.ts'],
  ignores: ['packages/worker/src/mcp/tool.ts'],
  rules: {
    'no-restricted-syntax': [
      'error',
      ...antfuRestrictedSyntax,
      regExpFromString,
      directToolRegistration,
    ],
  },
}, {
  files: ['packages/worker/src/api/v1/**/*.ts'],
  rules: {
    'no-restricted-syntax': [
      'error',
      ...antfuRestrictedSyntax,
      regExpFromString,
      directToolRegistration,
      handWrittenContractEnum,
    ],
  },
}, {
  files: ['packages/worker/test/**/*.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...antfuRestrictedSyntax, durableObjectAbort],
  },
}, {
  files: ['packages/*/test/**/*.ts', '**/*.test.ts'],
  plugins: { kioku },
  rules: {
    'kioku/no-elapsed-time': 'error',
  },
}, {
  files: ['**/*.{ts,mts,cts,js,mjs,cjs,vue}'],
  ignores: ['**/*.md/**'],
  plugins: { kioku },
  rules: {
    'kioku/no-narrative-comment': 'error',
  },
}, {
  files: ['**/*.vue'],
  rules: {
    'antfu/reasonable-newline': 'off',
    'vue/no-restricted-syntax': [
      'error',
      ...vueRestrictedDefaults,
      regExpFromString,
      ...vueDialogCalls,
    ],
  },
}, {
  files: ['packages/dashboard/src/pages/note/edit.vue'],
  rules: {
    'no-alert': 'off',
    'vue/no-restricted-syntax': [
      'error',
      ...vueRestrictedDefaults,
      regExpFromString,
      ...vueDialogCallsExceptConfirm,
    ],
  },
}, {
  files: ['scripts/*.test.mjs'],
  rules: {
    'test/no-import-node-test': 'off',
  },
})
