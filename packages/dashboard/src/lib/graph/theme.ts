import type { NoteType } from '../../api/types'
import type { Palette } from './model'

export interface GraphTheme {
  palette: Palette
  background: string
  edge: string
  accent: string
  text: string
  muted: string
  font: string
}

export const typeHues: Record<NoteType, string> = {
  fact: 'sky',
  decision: 'emerald',
  preference: 'fuchsia',
  instruction: 'amber',
  event: 'rose',
  person: 'orange',
  project: 'indigo',
  note: 'stone',
  task: 'lime',
}

export const folderHues = [
  'sky',
  'amber',
  'fuchsia',
  'emerald',
  'rose',
  'indigo',
  'lime',
  'orange',
  'cyan',
  'violet',
] as const

export function readTheme(root: HTMLElement = document.documentElement): GraphTheme {
  const style = getComputedStyle(root)
  const value = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  const dark = root.classList.contains('dark')
  const hue = (name: string) => name === 'stone'
    ? value(`--color-stone-${dark ? 500 : 400}`, '#888')
    : value(`--color-${name}-${dark ? 400 : 600}`, '#888')
  return {
    palette: {
      types: Object.fromEntries(Object.entries(typeHues).map(([type, name]) => [
        type,
        hue(name),
      ])) as Record<NoteType, string>,
      folders: folderHues.map(hue),
      other: value('--ui-text-dimmed', '#999'),
      ghost: value('--ui-text-dimmed', '#999'),
    },
    background: value('--ui-bg', '#fff'),
    edge: value('--ui-text-dimmed', '#999'),
    accent: value('--ui-primary', '#0f766e'),
    text: value('--ui-text-highlighted', '#111'),
    muted: value('--ui-text-muted', '#666'),
    font: value('--font-sans', 'system-ui, sans-serif'),
  }
}
