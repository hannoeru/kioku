<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { ApiFailure, useApi } from '../api/client'
import { keys } from '../api/queries'
import VaultStatus from '../components/health/VaultStatus.vue'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { formatDateTime } from '../lib/format'

const api = useApi()
const vault = useVault()

const drift = useQuery(() => ({
  queryKey: keys.drift(vault.value),
  queryFn: () => api.drift(vault.value),
}))

const health = useQuery(() => ({
  queryKey: keys.health,
  queryFn: () => api.health(),
}))
const vaultHealth = computed(() => health.data.value?.vaults.find(entry => entry.name === vault.value))

const notReady = computed(() => drift.error.value instanceof ApiFailure && drift.error.value.status === 404)
const report = computed(() => drift.data.value)
const groups = computed(() => report.value
  ? [
      { key: 'missing_vectors', label: 'Notes without meaning-search vectors', icon: 'i-pixelarticons-zoom-in', ids: report.value.missing_vectors, linked: true },
      { key: 'stale_mirrors', label: 'Markdown copies behind the note', icon: 'i-pixelarticons-files', ids: report.value.stale_mirrors, linked: true },
      { key: 'orphan_mirrors', label: 'Markdown copies of notes that no longer exist', icon: 'i-pixelarticons-file-delete', ids: report.value.orphan_mirrors, linked: false },
    ]
  : [])
const clean = computed(() => groups.value.every(group => group.ids.length === 0))
</script>

<template>
  <UDashboardPanel id="health">
    <template #header>
      <UDashboardNavbar title="Health">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto grid w-full max-w-3xl gap-6">
        <VaultStatus />
        <p class="text-sm text-muted">
          The state of the vault storage, and the drift report. Each night the reconcile job compares the vault with the search vectors and the Markdown copies in R2, and repairs what it can.
        </p>

        <QueryError v-if="health.error.value" :error="health.error.value" @retry="health.refetch()" />
        <UCard v-else-if="vaultHealth" variant="subtle" aria-label="Vault storage">
          <dl class="grid gap-2 text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-6">
            <dt class="text-muted">
              Keyword indexes
            </dt>
            <dd class="text-highlighted">
              {{ vaultHealth.fts && vaultHealth.trigram ? 'Ready' : `Missing: ${[!vaultHealth.fts && 'notes_fts', !vaultHealth.trigram && 'notes_fts_tri'].filter(Boolean).join(', ')}` }}
            </dd>
            <dt class="text-muted">
              Applied migrations
            </dt>
            <dd class="text-highlighted">
              {{ vaultHealth.migrations }}
            </dd>
            <dt class="text-muted">
              Last nightly snapshot
            </dt>
            <dd class="text-highlighted">
              <time v-if="vaultHealth.last_snapshot_at" :datetime="vaultHealth.last_snapshot_at">{{ formatDateTime(vaultHealth.last_snapshot_at) }}</time>
              <span v-else>None yet</span>
            </dd>
          </dl>
        </UCard>

        <UEmpty
          v-if="notReady || (report && !report.checked_at)"
          icon="i-pixelarticons-calendar"
          title="No reconcile report exists yet."
          description="The first one appears after the nightly job runs."
          variant="naked"
        />
        <QueryError v-else-if="drift.error.value" :error="drift.error.value" @retry="drift.refetch()" />
        <div v-else-if="drift.isPending.value" class="grid gap-3" role="status" aria-label="Loading the report">
          <USkeleton class="h-5 w-80" />
          <USkeleton v-for="index in 4" :key="index" class="h-16 w-full" />
        </div>
        <template v-else-if="report?.checked_at">
          <p class="text-highlighted">
            Checked {{ report.notes }} notes on <time :datetime="report.checked_at">{{ formatDateTime(report.checked_at) }}</time>.
            Repaired {{ report.repaired }} {{ report.repaired === 1 ? 'item' : 'items' }}.
          </p>
          <UAlert
            v-if="clean"
            color="success"
            variant="subtle"
            icon="i-pixelarticons-check"
            title="Everything matches."
            description="The vectors and the Markdown copies agree with the vault."
          />
          <div v-else class="grid gap-4">
            <UCard v-for="group in groups" :key="group.key" variant="subtle" :aria-label="group.label">
              <template #header>
                <h2 class="flex items-center gap-2 font-semibold text-highlighted">
                  <UIcon :name="group.icon" class="size-5 text-muted" />
                  {{ group.label }}
                  <UBadge :label="group.ids.length" :color="group.ids.length ? 'warning' : 'neutral'" variant="subtle" class="ms-auto" />
                </h2>
              </template>
              <ul v-if="group.ids.length" class="grid gap-1 font-mono text-sm">
                <li v-for="id in group.ids" :key="id">
                  <ULink v-if="group.linked" :to="{ name: 'note', params: { vault, id } }" class="text-primary underline underline-offset-4">
                    {{ id }}
                  </ULink>
                  <span v-else>{{ id }}</span>
                </li>
              </ul>
              <p v-else class="text-sm text-muted">
                None.
              </p>
            </UCard>
          </div>
        </template>
      </div>
    </template>
  </UDashboardPanel>
</template>
