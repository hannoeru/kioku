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
  const patched = new Set<string>()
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
        patched.add(patch.file)
        if (!patch.find)
          return patch.replace
        if (!code.includes(patch.find))
          this.error(`@nuxt/ui changed ${patch.file}: "${patch.find}" is gone. Update cspPatches in packages/dashboard/plugins.ts.`)
        return code.replaceAll(patch.find, patch.replace)
      },
      // The dev server and Vitest load modules on demand, so only a full build proves that every target file is still in use.
      buildEnd(error) {
        if (error || this.environment.mode !== 'build' || this.environment.config.consumer !== 'client')
          return
        const missing = cspPatches.filter(patch => !patched.has(patch.file)).map(patch => patch.file)
        if (missing.length > 0)
          this.error(`@nuxt/ui no longer loads ${missing.join(', ')}. Update cspPatches in packages/dashboard/plugins.ts.`)
      },
    },
    vue(),
    ui({
      root,
      ui: {
        colors: {
          primary: 'teal',
          neutral: 'neutral',
        },
        icons: {
          arrowDown: 'i-pixelarticons-arrow-down',
          arrowLeft: 'i-pixelarticons-arrow-left',
          arrowRight: 'i-pixelarticons-arrow-right',
          arrowUp: 'i-pixelarticons-arrow-up',
          caution: 'i-pixelarticons-square-alert',
          check: 'i-pixelarticons-check',
          chevronDoubleLeft: 'i-pixelarticons-chevron-left',
          chevronDoubleRight: 'i-pixelarticons-chevron-right',
          chevronDown: 'i-pixelarticons-chevron-down',
          chevronLeft: 'i-pixelarticons-chevron-left',
          chevronRight: 'i-pixelarticons-chevron-right',
          chevronUp: 'i-pixelarticons-chevron-up',
          close: 'i-pixelarticons-close',
          copy: 'i-pixelarticons-clipboard',
          copyCheck: 'i-pixelarticons-clipboard-note',
          dark: 'i-pixelarticons-moon',
          drag: 'i-pixelarticons-more-vertical',
          edit: 'i-pixelarticons-pencil',
          ellipsis: 'i-pixelarticons-more-horizontal',
          error: 'i-pixelarticons-letter-x-circle',
          external: 'i-pixelarticons-external-link',
          eye: 'i-pixelarticons-eye',
          eyeOff: 'i-pixelarticons-eye-off',
          file: 'i-pixelarticons-file',
          folder: 'i-pixelarticons-folder',
          folderOpen: 'i-pixelarticons-folder',
          hash: 'i-pixelarticons-hash',
          info: 'i-pixelarticons-info-box',
          light: 'i-pixelarticons-sun',
          loading: 'i-pixelarticons-loader',
          menu: 'i-pixelarticons-menu',
          minus: 'i-pixelarticons-minus',
          panelClose: 'i-pixelarticons-chevron-left',
          panelOpen: 'i-pixelarticons-chevron-right',
          plus: 'i-pixelarticons-plus',
          reload: 'i-pixelarticons-reload',
          search: 'i-pixelarticons-search',
          stop: 'i-pixelarticons-square',
          star: 'i-pixelarticons-star',
          success: 'i-pixelarticons-check',
          system: 'i-pixelarticons-monitor',
          tip: 'i-pixelarticons-lightbulb',
          trash: 'i-pixelarticons-trash',
          upload: 'i-pixelarticons-upload',
          warning: 'i-pixelarticons-warning-diamond',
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
