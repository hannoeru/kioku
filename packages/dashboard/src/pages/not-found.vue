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
        icon="i-tabler-file-off"
        title="This page does not exist"
        description="Check the address, or go back to your notes."
        :actions="[{ label: 'Open notes', icon: 'i-tabler-notebook', to: { name: 'notes' } }]"
        variant="naked"
        class="py-16"
      />
    </template>
  </UDashboardPanel>
</template>
