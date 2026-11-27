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
          arrowDown: 'i-tabler-arrow-down',
          arrowLeft: 'i-tabler-arrow-left',
          arrowRight: 'i-tabler-arrow-right',
          arrowUp: 'i-tabler-arrow-up',
          caution: 'i-tabler-alert-square-rounded',
          check: 'i-tabler-check',
          chevronDoubleLeft: 'i-tabler-chevrons-left',
          chevronDoubleRight: 'i-tabler-chevrons-right',
          chevronDown: 'i-tabler-chevron-down',
          chevronLeft: 'i-tabler-chevron-left',
          chevronRight: 'i-tabler-chevron-right',
          chevronUp: 'i-tabler-chevron-up',
          close: 'i-tabler-x',
          copy: 'i-tabler-copy',
          copyCheck: 'i-tabler-copy-check',
          dark: 'i-tabler-moon',
          drag: 'i-tabler-grip-vertical',
          edit: 'i-tabler-pencil',
          ellipsis: 'i-tabler-dots',
          error: 'i-tabler-square-rounded-x',
          external: 'i-tabler-external-link',
          eye: 'i-tabler-eye',
          eyeOff: 'i-tabler-eye-off',
          file: 'i-tabler-file',
          folder: 'i-tabler-folder',
          folderOpen: 'i-tabler-folder-open',
          hash: 'i-tabler-hash',
          info: 'i-tabler-info-square-rounded',
          light: 'i-tabler-sun',
          loading: 'i-tabler-loader-2',
          menu: 'i-tabler-menu',
          minus: 'i-tabler-minus',
          panelClose: 'i-tabler-layout-sidebar-left-collapse',
          panelOpen: 'i-tabler-layout-sidebar-left-expand',
          plus: 'i-tabler-plus',
          reload: 'i-tabler-reload',
          search: 'i-tabler-search',
          stop: 'i-tabler-player-stop',
          star: 'i-tabler-star',
          success: 'i-tabler-square-rounded-check',
          system: 'i-tabler-device-desktop',
          tip: 'i-tabler-bulb',
          trash: 'i-tabler-trash',
          upload: 'i-tabler-upload',
          warning: 'i-tabler-alert-triangle',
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
