<script setup lang="ts">
import { useApi } from '../../api/client'
import { useSession } from '../../api/queries'

const api = useApi()
const session = useSession()
</script>

<template>
  <UPageCard
    title="Export"
    description="Download a vault as a zip of Markdown files with a manifest. Every note is in it, also the archived and superseded ones. kioku import reads the same format."
    variant="naked"
  />

  <UPageCard variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'items-stretch' }">
    <ul class="divide-y divide-default">
      <li v-for="vault in session.data.value?.vaults ?? []" :key="vault" class="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <p class="flex items-center gap-2 text-sm">
          <UIcon name="i-pixelarticons-database" class="size-5 text-muted" />
          <span>Vault <strong class="font-medium text-highlighted">{{ vault }}</strong></span>
        </p>
        <UButton
          :to="api.exportUrl(vault)"
          external
          download
          label="Export as zip"
          icon="i-pixelarticons-download"
          color="neutral"
          variant="outline"
          :aria-label="`Export the vault ${vault} as a zip`"
        />
      </li>
    </ul>
  </UPageCard>
</template>
