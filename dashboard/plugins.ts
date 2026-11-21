import type { PluginOption } from 'vite'
import { join } from 'node:path'
import ui from '@nuxt/ui/vite'
import vue from '@vitejs/plugin-vue'

const root = import.meta.dirname

interface RuntimePatch {
  file: string
  find?: string
  replace: string
}

// The CSP (style-src 'self') blocks <style> elements that Nuxt UI creates at runtime: the color variables (src/main.css defines them instead) and the transition guard of the vueuse color mode.
const cspPatches: RuntimePatch[] = [
  { file: 'runtime/plugins/colors.js', replace: 'export default { install() {} }' },
  { file: 'runtime/vue/plugins/color-mode.js', find: 'useDark()', replace: 'useDark({ disableTransition: false })' },
  { file: 'runtime/vue/stubs/base.js', find: 'useColorModeVueUse()', replace: 'useColorModeVueUse({ disableTransition: false })' },
]

export function dashboard(): PluginOption[] {
  return [
    {
      name: 'kioku-dashboard-source',
      config: () => ({
        publicDir: join(root, 'public'),
        resolve: {
          alias: [
            {
              find: /^\/dashboard\//,
              replacement: join(root, '/'),
            },
          ],
        },
      }),
    },
    {
      name: 'kioku-dashboard-csp',
      enforce: 'pre',
      transform(code, id) {
        const file = id.split('?')[0]!.replaceAll('\\', '/')
        const patch = cspPatches.find(patch => file.endsWith(`/@nuxt/ui/dist/${patch.file}`))
        if (!patch)
          return
        if (!patch.find)
          return patch.replace
        if (!code.includes(patch.find))
          this.error(`@nuxt/ui changed ${patch.file}: "${patch.find}" is gone. Update cspPatches in dashboard/plugins.ts.`)
        return code.replaceAll(patch.find, patch.replace)
      },
    },
    vue(),
    ui({
      root,
      ui: {
        colors: {
          primary: 'ai',
          neutral: 'slate',
        },
      },
      theme: {
        colors: [
          'primary',
          'success',
          'warning',
          'error',
        ],
      },
      autoImport: {
        dts: join(root, 'auto-imports.d.ts'),
      },
      components: {
        dts: join(root, 'components.d.ts'),
        dirs: [],
      },
      icon: {
        clientBundle: {
          scan: {
            globInclude: ['src/**/*.{vue,ts}'],
          },
        },
      },
    }),
  ]
}
