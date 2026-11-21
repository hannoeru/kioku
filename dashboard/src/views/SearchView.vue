<script setup lang="ts">
import type { SearchMode } from '../api/types'
import type { Filters } from '../components/NoteFilters.vue'
import type { SearchInput } from '../components/SearchForm.vue'
import { useQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import { noteStatuses, noteTypes, searchModes } from '../api/types'
import NoteFilters from '../components/NoteFilters.vue'
import NoteRow from '../components/NoteRow.vue'
import QueryError from '../components/QueryError.vue'
import SearchForm from '../components/SearchForm.vue'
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
  <section class="max-w-62rem" aria-labelledby="search-title">
    <h1 id="search-title" class="page-title mt-0">
      Search
    </h1>
    <SearchForm class="my-6" :value="input" @search="onSearch" />
    <NoteFilters class="mb-6" :filters="filters" @change="onFilters" />

    <template v-if="input.q">
      <QueryError v-if="search.error.value" :error="search.error.value" @retry="search.refetch()" />
      <p v-else-if="search.isPending.value" class="hint" role="status">
        Searching…
      </p>
      <template v-else-if="search.data.value">
        <div class="mb-3" role="status">
          <p class="m-0">
            {{ search.data.value.results.length }} {{ search.data.value.results.length === 1 ? 'result' : 'results' }},
            found by {{ modeNames[search.data.value.mode_used] }} search.
          </p>
          <p v-if="search.data.value.notice" class="notice">
            {{ search.data.value.notice }}
          </p>
        </div>
        <ul v-if="search.data.value.results.length" class="list-none m-0 p-0 border-t border-rule">
          <NoteRow v-for="item in search.data.value.results" :key="item.id" :vault="vault" :item="item" />
        </ul>
        <p v-else class="hint">
          Nothing matched. Try other words, or switch to meaning search.
        </p>
      </template>
    </template>
    <p v-else class="hint">
      Type what you are looking for. Meaning search also finds notes in other languages.
    </p>
  </section>
</template>

<style scoped>
.notice {
  margin: 0.5rem 0 0;
  padding: 0.5rem 0.75rem;
  border-inline-start: 3px solid var(--ai);
  background: var(--ai-soft);
}
</style>
