import antfu from '@antfu/eslint-config'

const antfuRestrictedSyntax = ['TSEnumDeclaration[const=true]', 'TSExportAssignment']

const directToolRegistration = {
  selector: 'CallExpression[callee.property.name=\'registerTool\']',
  message: 'Register an MCP tool with registerTool(server, ...) from packages/worker/src/mcp/tool.ts. It keeps only the keys of the output schema in structuredContent, so a new vault field cannot leak into MCP output.',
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
  files: ['packages/worker/src/**/*.ts'],
  ignores: ['packages/worker/src/mcp/tool.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...antfuRestrictedSyntax, directToolRegistration],
  },
})
