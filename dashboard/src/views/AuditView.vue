<script setup lang="ts">
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { formatDateTime } from '../lib/format'
import { queryText } from '../lib/route-query'

const api = useApi()
const route = useRoute()
const vault = useVault()
const noteId = computed(() => queryText(route.query.note_id))

const audit = useInfiniteQuery(() => ({
  queryKey: [...keys.audit(vault.value), noteId.value],
  queryFn: ({ pageParam }) => api.audit(vault.value, { note_id: noteId.value, cursor: pageParam, limit: 50 }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: last => last.next_cursor ?? undefined,
}))

const items = computed(() => audit.data.value?.pages.flatMap(page => page.items) ?? [])
</script>

<template>
  <section class="max-w-68rem" aria-labelledby="audit-title">
    <h1 id="audit-title" class="page-title mt-0 mb-2">
      Audit log
    </h1>
    <p class="hint mt-0 mb-6 max-w-40rem">
      Every write, edit and forget, newest first. The log keeps who made the change, never the deleted text.
    </p>
    <p v-if="noteId" class="mb-4">
      Showing one note only.
      <RouterLink :to="{ name: 'audit', params: { vault } }">
        Show all notes
      </RouterLink>
    </p>

    <QueryError v-if="audit.error.value" :error="audit.error.value" @retry="audit.refetch()" />
    <p v-else-if="audit.isPending.value" class="hint" role="status">
      Loading the audit log…
    </p>
    <p v-else-if="items.length === 0" class="hint">
      Nothing is in the audit log yet.
    </p>
    <template v-else>
      <div class="scroll">
        <table class="audit">
          <caption class="visually-hidden">
            Audit log entries
          </caption>
          <thead>
            <tr>
              <th scope="col">
                When
              </th>
              <th scope="col">
                Action
              </th>
              <th scope="col">
                Note
              </th>
              <th scope="col">
                By
              </th>
              <th scope="col">
                Summary
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="entry in items" :key="entry.id">
              <td class="tabular nowrap">
                <time :datetime="entry.at">{{ formatDateTime(entry.at) }}</time>
              </td>
              <td class="nowrap">
                {{ entry.op.replaceAll('_', ' ') }}
              </td>
              <td>
                <RouterLink v-if="entry.note_id" :to="{ name: 'note', params: { vault, id: entry.note_id } }" :aria-label="`Open note ${entry.note_id}`">
                  Open
                </RouterLink>
              </td>
              <td>
                {{ entry.actor_name ?? entry.actor_client }}
                <span v-if="entry.token_id" class="hint">(access token)</span>
              </td>
              <td>{{ entry.summary }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="mt-5 flex items-center gap-3">
        <button v-if="audit.hasNextPage.value" type="button" class="btn" :disabled="audit.isFetchingNextPage.value" @click="audit.fetchNextPage()">
          {{ audit.isFetchingNextPage.value ? 'Loading…' : 'Show older entries' }}
        </button>
        <p class="hint m-0" role="status">
          Showing {{ items.length }} entries
        </p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.scroll {
  overflow-x: auto;
}

.audit {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.93rem;
}

.audit :is(th, td) {
  padding: 0.55rem 0.75rem;
  border-block-end: 1px solid var(--rule);
  text-align: start;
  vertical-align: top;
}

.audit thead th {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--muted);
}

.nowrap {
  white-space: nowrap;
}
</style>
