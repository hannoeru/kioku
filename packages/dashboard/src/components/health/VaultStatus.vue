<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { useApi } from '../../api/client'
import { keys } from '../../api/queries'
import { useVault } from '../../composables/useVault'
import { formatDateTime } from '../../lib/format'
import QueryError from '../QueryError.vue'

const api = useApi()
const vault = useVault()

const status = useQuery(() => ({
  queryKey: keys.vaultStatus(vault.value),
  queryFn: () => api.vaultStatus(vault.value),
}))
</script>

<template>
  <section class="grid gap-4" aria-label="Vault status">
    <QueryError v-if="status.error.value" :error="status.error.value" @retry="status.refetch()" />
    <div v-else-if="status.isPending.value" class="grid gap-3" role="status" aria-label="Loading the vault status">
      <USkeleton class="h-5 w-80" />
      <USkeleton class="h-16 w-full" />
    </div>
    <template v-else-if="status.data.value">
      <p class="text-highlighted">
        {{ status.data.value.notes.active }} active, {{ status.data.value.notes.superseded }} superseded and {{ status.data.value.notes.archived }} archived notes.
      </p>
      <UAlert
        v-if="status.data.value.waiting_for_vectors > 0"
        color="warning"
        variant="subtle"
        icon="i-pixelarticons-clock"
        :title="`${status.data.value.waiting_for_vectors} ${status.data.value.waiting_for_vectors === 1 ? 'note waits' : 'notes wait'} for vectors.`"
        description="Search by meaning cannot find these notes until the Queue embeds them. Keyword search finds them now."
      />
      <UCard variant="subtle" aria-label="Collections">
        <template #header>
          <h2 class="flex items-center gap-2 font-semibold text-highlighted">
            <UIcon name="i-pixelarticons-folder" class="size-5 text-muted" />
            Collections
            <UBadge :label="status.data.value.collections.length" color="neutral" variant="subtle" class="ms-auto" />
          </h2>
        </template>
        <ul v-if="status.data.value.collections.length" class="grid gap-3">
          <li v-for="collection in status.data.value.collections" :key="collection.name" class="grid gap-0.5">
            <span class="font-mono text-sm text-highlighted">{{ collection.name }}</span>
            <span v-if="collection.description" class="text-sm">{{ collection.description }}</span>
            <span class="text-xs text-muted">
              {{ collection.files }} {{ collection.files === 1 ? 'file' : 'files' }}, changed <time :datetime="collection.updated_at">{{ formatDateTime(collection.updated_at) }}</time>
            </span>
          </li>
        </ul>
        <p v-else class="text-sm text-muted">
          None. Add a folder of Markdown files with kioku collection add.
        </p>
      </UCard>
    </template>
  </section>
</template>
