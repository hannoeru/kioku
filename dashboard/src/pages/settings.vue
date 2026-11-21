<script setup lang="ts">
import { settingsLinks } from '../navigation'
</script>

<template>
  <UDashboardPanel id="settings" :ui="{ body: 'lg:py-12' }">
    <template #header>
      <UDashboardNavbar title="Settings">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>

      <UDashboardToolbar>
        <UNavigationMenu :items="settingsLinks" highlight class="-mx-1 flex-1" aria-label="Settings" />
      </UDashboardToolbar>
    </template>

    <template #body>
      <div class="mx-auto flex w-full flex-col gap-4 sm:gap-6 lg:max-w-2xl lg:gap-10">
        <RouterView />
      </div>
    </template>
  </UDashboardPanel>
</template>
