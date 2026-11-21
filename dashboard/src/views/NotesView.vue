<script setup lang="ts">
import type { Filters } from '../components/NoteFilters.vue'
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import { listSorts, noteStatuses, noteTypes } from '../api/types'
import NoteFilters from '../components/NoteFilters.vue'
import NoteRow from '../components/NoteRow.vue'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { cleanQuery, queryChoice, queryText } from '../lib/route-query'

const api = useApi()
const route = useRoute()
const router = useRouter()
const vault = useVault()

const filters = computed<Filters>(() => ({
  type: queryChoice(route.query.type, noteTypes),
  status: queryChoice(route.query.status, noteStatuses),
  path_prefix: queryText(route.query.path_prefix),
  sort: queryChoice(route.query.sort, listSorts),
}))

const notes = useInfiniteQuery(() => ({
  queryKey: [...keys.notes(vault.value), filters.value],
  queryFn: ({ pageParam }) => api.listNotes(vault.value, { ...filters.value, cursor: pageParam, limit: 50 }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: last => last.next_cursor ?? undefined,
}))

const items = computed(() => notes.data.value?.pages.flatMap(page => page.items) ?? [])

function applyFilters(next: Filters) {
  router.push({ query: cleanQuery({ ...next }) })
}
</script>

<template>
  <section class="max-w-62rem" aria-labelledby="notes-title">
    <h1 id="notes-title" class="page-title mt-0">
      Notes
    </h1>
    <NoteFilters class="my-6" :filters="filters" sortable @change="applyFilters" />

    <QueryError v-if="notes.error.value" :error="notes.error.value" @retry="notes.refetch()" />
    <p v-else-if="notes.isPending.value" class="hint" role="status">
      Loading notes…
    </p>
    <p v-else-if="items.length === 0" class="hint">
      No notes match these filters. Change a filter, or write a note from an MCP client.
    </p>
    <template v-else>
      <ul class="list-none m-0 p-0 border-t border-rule">
        <NoteRow v-for="item in items" :key="item.id" :vault="vault" :item="item" />
      </ul>
      <div class="mt-5 flex items-center gap-3">
        <button
          v-if="notes.hasNextPage.value"
          type="button"
          class="btn"
          :disabled="notes.isFetchingNextPage.value"
          @click="notes.fetchNextPage()"
        >
          {{ notes.isFetchingNextPage.value ? 'Loading…' : 'Show more notes' }}
        </button>
        <p class="hint m-0" role="status">
          Showing {{ items.length }} {{ items.length === 1 ? 'note' : 'notes' }}
        </p>
      </div>
    </template>
  </section>
</template>
