import { defineConfig, presetWind4 } from 'unocss'

export default defineConfig({
  presets: [
    presetWind4({
      preflights: { reset: true },
    }),
  ],
  theme: {
    colors: {
      paper: 'var(--paper)',
      surface: 'var(--surface)',
      ink: 'var(--ink)',
      muted: 'var(--muted)',
      rule: 'var(--rule)',
      ai: 'var(--ai)',
      aisoft: 'var(--ai-soft)',
      shu: 'var(--shu)',
      shusoft: 'var(--shu-soft)',
    },
  },
  shortcuts: {
    'btn': 'inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap min-h-9 px-3.5 rounded-md border border-rule bg-surface text-ink text-sm font-medium cursor-pointer hover:border-ai disabled:opacity-50 disabled:cursor-not-allowed',
    'btn-primary': 'btn border-ai bg-ai text-paper hover:brightness-110',
    'btn-danger': 'btn border-shu bg-shu text-paper hover:brightness-110',
    'btn-quiet': 'btn border-transparent bg-transparent hover:bg-aisoft',
    'field': 'block w-full min-h-9 px-3 py-1.5 rounded-md border border-rule bg-surface text-ink text-base',
    'field-label': 'block text-sm font-medium text-ink mb-1',
    'hint': 'text-sm text-muted',
    'panel': 'rounded-lg border border-rule bg-surface',
    'page-title': 'text-2xl font-semibold tracking-tight text-ink',
  },
})
