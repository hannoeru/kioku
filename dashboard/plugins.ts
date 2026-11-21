import type { PluginOption } from 'vite'
import { join } from 'node:path'
import vue from '@vitejs/plugin-vue'
import UnoCSS from 'unocss/vite'

export function dashboard(): PluginOption[] {
  return [
    {
      name: 'kioku-dashboard-source',
      config: () => ({
        publicDir: join(import.meta.dirname, 'public'),
        resolve: {
          alias: [
            {
              find: /^\/dashboard\//,
              replacement: join(import.meta.dirname, '/'),
            },
          ],
        },
      }),
    },
    vue(),
    UnoCSS({
      configFile: join(import.meta.dirname, 'uno.config.ts'),
    }),
  ]
}
