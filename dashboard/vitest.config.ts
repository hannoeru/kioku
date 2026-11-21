import { defineConfig } from 'vitest/config'
import { dashboard } from './plugins.ts'

export default defineConfig({
  plugins: [
    dashboard(),
  ],
  test: {
    environment: 'happy-dom',
  },
})
