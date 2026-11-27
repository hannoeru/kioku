import type { GraphTheme } from '../lib/graph/theme'
import { onBeforeUnmount, onMounted, shallowRef } from 'vue'
import { readTheme } from '../lib/graph/theme'

export function useGraphTheme() {
  const theme = shallowRef<GraphTheme>(readTheme())
  const observer = new MutationObserver(() => {
    theme.value = readTheme()
  })
  onMounted(() => observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['class'],
  }))
  onBeforeUnmount(() => observer.disconnect())
  return theme
}
