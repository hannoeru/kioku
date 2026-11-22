import antfu from '@antfu/eslint-config'

export default antfu({
  ignores: ['**/worker-configuration.d.ts', '!.agents', '!.agents/**'],
}, {
  files: ['packages/eval/src/main.ts', 'packages/vectorize-probe/src/main.ts'],
  rules: {
    'no-console': 'off',
    'antfu/no-top-level-await': 'off',
  },
})
