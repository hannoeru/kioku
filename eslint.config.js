import antfu from '@antfu/eslint-config'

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

export default antfu({
  ignores: ['**/worker-configuration.d.ts', '!.agents', '!.agents/**'],
}, {
  files: ['packages/eval/src/main.ts'],
  rules: {
    'no-console': 'off',
    'antfu/no-top-level-await': 'off',
  },
}, {
  files: ['packages/*/src/**/*.ts'],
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
  files: ['packages/worker/test/**/*.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...antfuRestrictedSyntax, durableObjectAbort],
  },
})
