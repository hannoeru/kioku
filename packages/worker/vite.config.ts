import { cloudflare } from '@cloudflare/vite-plugin'
import { defineConfig } from 'vite-plus'
import { dashboard } from '../dashboard/plugins.ts'

export default defineConfig({
  plugins: [
    dashboard(),
    cloudflare(),
  ],
  server: { port: 8788 },
})
