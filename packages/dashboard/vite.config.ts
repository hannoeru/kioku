import { defineConfig } from 'vite-plus'
import { dashboard } from './plugins.ts'

export default defineConfig({
  plugins: [
    dashboard(),
  ],
  test: {
    environment: 'happy-dom',
  },
})
