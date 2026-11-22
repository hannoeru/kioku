<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import { computed } from 'vue'
import { useVault } from '../composables/useVault'

const props = defineProps<{ vaults: string[], collapsed?: boolean }>()

const vault = useVault()

const items = computed<DropdownMenuItem[]>(() => props.vaults.map(name => ({
  label: name,
  icon: 'i-pixelarticons-database',
  type: 'checkbox',
  checked: name === vault.value,
  to: { name: 'notes', params: { vault: name } },
})))
</script>

<template>
  <UDropdownMenu
    v-if="props.vaults.length > 1"
    :items="items"
    :content="{ align: 'center', collisionPadding: 12 }"
    :ui="{ content: props.collapsed ? 'w-40' : 'w-(--reka-dropdown-menu-trigger-width)' }"
  >
    <UButton
      :label="props.collapsed ? undefined : `Vault: ${vault}`"
      :aria-label="`Vault ${vault}. Switch vault`"
      icon="i-pixelarticons-database"
      :trailing-icon="props.collapsed ? undefined : 'i-pixelarticons-chevrons-vertical'"
      color="neutral"
      variant="ghost"
      block
      :square="props.collapsed"
      class="data-[state=open]:bg-elevated"
      :ui="{ trailingIcon: 'text-dimmed' }"
    />
  </UDropdownMenu>
  <UTooltip v-else :text="`Vault ${vault}`" :disabled="!props.collapsed">
    <p class="flex items-center gap-1.5 px-2.5 py-1.5 text-sm text-muted" :class="props.collapsed && 'justify-center'">
      <UIcon name="i-pixelarticons-database" class="size-5 shrink-0" />
      <span v-if="!props.collapsed">Vault <strong class="font-medium text-highlighted">{{ vault }}</strong></span>
      <span v-else class="sr-only">Vault {{ vault }}</span>
    </p>
  </UTooltip>
</template>
