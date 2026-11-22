<script setup lang="ts">
import { computed } from 'vue'
import { useSyncStatus } from '../api/queries'
import { useVault } from '../composables/useVault'
import { syncState, syncStateDisplay } from '../lib/sync'

const vault = useVault()
const status = useSyncStatus(vault)

const shown = computed(() => {
  const data = status.data.value
  if (!data)
    return undefined
  const state = syncState(data)
  if (state === 'off')
    return undefined
  const display = syncStateDisplay[state]
  return { state, icon: display.icon, color: display.color, label: display.label(data) }
})
</script>

<template>
  <UTooltip v-if="shown" :text="shown.label">
    <UButton
      :to="{ name: 'sync', query: { vault } }"
      :icon="shown.icon"
      :color="shown.color"
      :aria-label="shown.label"
      :data-sync-state="shown.state"
      variant="ghost"
      square
    />
  </UTooltip>
</template>
