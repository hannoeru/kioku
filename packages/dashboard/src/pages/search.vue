<script setup lang="ts">
import type { SearchMode } from '../api/types'
import type { Filters } from '../components/notes/NoteFilters.vue'
import type { SearchInput } from '../components/notes/SearchForm.vue'
import { useQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import { noteStatuses, noteTypes, searchModes } from '../api/types'
import NoteFilters from '../components/notes/NoteFilters.vue'
import NoteListItem from '../components/notes/NoteListItem.vue'
import SearchForm from '../components/notes/SearchForm.vue'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { parseTags } from '../lib/format'
import { cleanQuery, queryChoice, queryText } from '../lib/route-query'

const api = useApi()
const route = useRoute()
const router = useRouter()
const vault = useVault()

const input = computed<SearchInput>(() => ({
  q: queryText(route.query.q) ?? '',
  mode: queryChoice(route.query.mode, searchModes) ?? 'auto',
  tags: queryText(route.query.tags) ?? '',
  since: queryText(route.query.since) ?? '',
}))
const filters = computed<Filters>(() => ({
  type: queryChoice(route.query.type, noteTypes),
  status: queryChoice(route.query.status, noteStatuses),
  path_prefix: queryText(route.query.path_prefix),
}))

const search = useQuery(() => ({
  queryKey: [...keys.search(vault.value), input.value, filters.value],
  queryFn: () => api.searchNotes(vault.value, {
    q: input.value.q,
    mode: input.value.mode,
    ...filters.value,
    tags: parseTags(input.value.tags),
    since: input.value.since ? `${input.value.since}T00:00:00Z` : undefined,
  }),
  enabled: input.value.q.length > 0,
}))

const modeNames: Record<SearchMode | 'hybrid', string> = { auto: 'auto', keyword: 'keyword', semantic: 'meaning', hybrid: 'keyword and meaning' }

function go(query: Record<string, string | undefined>) {
  router.push({ query: cleanQuery(query) })
}

function onSearch(next: SearchInput) {
  go({ ...filters.value, ...next, mode: next.mode === 'auto' ? undefined : next.mode })
}

function onFilters(next: Filters) {
  go({ ...input.value, mode: input.value.mode === 'auto' ? undefined : input.value.mode, ...next })
}
</script>

<template>
  <UDashboardPanel id="search">
    <template #header>
      <UDashboardNavbar title="Search">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="mx-auto grid w-full max-w-4xl gap-6">
        <SearchForm :value="input" @search="onSearch" />
        <NoteFilters :filters="filters" @change="onFilters" />

        <template v-if="input.q">
          <QueryError v-if="search.error.value" :error="search.error.value" @retry="search.refetch()" />
          <div v-else-if="search.isPending.value" class="grid gap-3" role="status" aria-label="Searching">
            <USkeleton v-for="index in 4" :key="index" class="h-16 w-full" />
          </div>
          <template v-else-if="search.data.value">
            <div class="grid gap-3" role="status">
              <p class="text-highlighted">
                {{ search.data.value.results.length }} {{ search.data.value.results.length === 1 ? 'result' : 'results' }},
                found by {{ modeNames[search.data.value.mode_used] }} search.
              </p>
              <UAlert v-if="search.data.value.notice" color="neutral" variant="subtle" icon="i-pixelarticons-info-box" :title="search.data.value.notice" />
            </div>
            <ul v-if="search.data.value.results.length" class="divide-y divide-default overflow-hidden rounded-lg border border-default">
              <NoteListItem
                v-for="item in search.data.value.results"
                :key="item.id"
                :item="item"
                :to="{ name: 'note', params: { vault, id: item.id } }"
              />
            </ul>
            <UEmpty v-else icon="i-pixelarticons-zoom-out" title="Nothing matched" description="Try other words, or switch to meaning search." variant="naked" />
          </template>
        </template>
        <UEmpty
          v-else
          icon="i-pixelarticons-search"
          title="Search your memory"
          description="Type what you are looking for. Meaning search also finds notes in other languages. Press ⌘K (Ctrl+K) anywhere for a quick lookup."
          variant="naked"
        />
      </div>
    </template>
  </UDashboardPanel>
</template>
