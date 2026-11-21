import antfu from '@antfu/eslint-config'

export default antfu({
  ignores: ['**/worker-configuration.d.ts', '!.pi', '!.pi/**'],
})
