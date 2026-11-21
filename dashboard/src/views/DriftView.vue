<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { ApiFailure, useApi } from '../api/client'
import { keys } from '../api/queries'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { formatDateTime } from '../lib/format'

const api = useApi()
const vault = useVault()

const drift = useQuery(() => ({
  queryKey: keys.drift(vault.value),
  queryFn: () => api.drift(vault.value),
}))

const notReady = computed(() => drift.error.value instanceof ApiFailure && drift.error.value.status === 404)
const report = computed(() => drift.data.value)
const groups = computed(() => report.value
  ? [
      { key: 'missing_vectors', label: 'Notes without meaning-search vectors', ids: report.value.missing_vectors },
      { key: 'orphan_vectors', label: 'Vectors of notes that no longer exist', ids: report.value.orphan_vectors },
      { key: 'stale_mirrors', label: 'Markdown copies behind the note', ids: report.value.stale_mirrors },
      { key: 'orphan_mirrors', label: 'Markdown copies of notes that no longer exist', ids: report.value.orphan_mirrors },
    ]
  : [])
const clean = computed(() => groups.value.every(group => group.ids.length === 0))
</script>

<template>
  <section class="max-w-56rem" aria-labelledby="drift-title">
    <h1 id="drift-title" class="page-title mt-0 mb-2">
      Drift
    </h1>
    <p class="hint mt-0 mb-6 max-w-40rem">
      The nightly reconcile job compares the vault with the search vectors and the Markdown copies in R2, and repairs what it can.
    </p>

    <p v-if="notReady" class="panel p-4">
      No reconcile report exists yet. The first one appears after the nightly job runs.
    </p>
    <QueryError v-else-if="drift.error.value" :error="drift.error.value" @retry="drift.refetch()" />
    <p v-else-if="drift.isPending.value" class="hint" role="status">
      Loading the report…
    </p>
    <template v-else-if="report">
      <p v-if="!report.checked_at" class="panel p-4">
        No reconcile report exists yet. The first one appears after the nightly job runs.
      </p>
      <template v-else>
        <p>
          Checked {{ report.notes }} notes on <time :datetime="report.checked_at">{{ formatDateTime(report.checked_at) }}</time>.
          Repaired {{ report.repaired }} {{ report.repaired === 1 ? 'item' : 'items' }}.
        </p>
        <p v-if="clean" class="panel p-4">
          Everything matches. The vectors and the Markdown copies agree with the vault.
        </p>
        <div v-else class="grid gap-4">
          <section v-for="group in groups" :key="group.key" class="panel p-4" :aria-label="group.label">
            <h2 class="m-0 text-base">
              {{ group.label }}: {{ group.ids.length }}
            </h2>
            <ul v-if="group.ids.length" class="ids">
              <li v-for="id in group.ids" :key="id">
                <RouterLink v-if="group.key === 'missing_vectors' || group.key === 'stale_mirrors'" :to="{ name: 'note', params: { vault, id } }">
                  {{ id }}
                </RouterLink>
                <span v-else>{{ id }}</span>
              </li>
            </ul>
          </section>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.ids {
  margin: 0.5rem 0 0;
  padding-inline-start: 1.2rem;
  font-size: 0.9rem;
}
</style>
