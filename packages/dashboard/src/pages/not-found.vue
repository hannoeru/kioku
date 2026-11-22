<script setup lang="ts">
import { useVault } from '../composables/useVault'

const vault = useVault()
</script>

<template>
  <UDashboardPanel id="not-found">
    <template #header>
      <UDashboardNavbar title="Not found">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>
    <template #body>
      <UEmpty
        icon="i-pixelarticons-file-off"
        title="This page does not exist"
        description="Check the address, or go back to your notes."
        :actions="vault ? [{ label: 'Open notes', icon: 'i-pixelarticons-notebook', to: { name: 'notes', params: { vault } } }] : []"
        variant="naked"
        class="py-16"
      />
    </template>
  </UDashboardPanel>
</template>
