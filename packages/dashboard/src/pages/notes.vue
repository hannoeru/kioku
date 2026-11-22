<script setup lang="ts">
import type { Filters } from '../components/notes/NoteFilters.vue'
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import { listSorts, noteStatuses, noteTypes } from '../api/types'
import NoteFilters from '../components/notes/NoteFilters.vue'
import NoteListItem from '../components/notes/NoteListItem.vue'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { cleanQuery, queryChoice, queryText } from '../lib/route-query'

const api = useApi()
const route = useRoute()
const router = useRouter()
const vault = useVault()

const openId = computed(() => typeof route.params.id === 'string' ? route.params.id : undefined)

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

function noteLink(id: string) {
  return { name: 'note', params: { vault: vault.value, id }, query: route.query }
}

function applyFilters(next: Filters) {
  router.push({ name: 'notes', params: { vault: vault.value }, query: cleanQuery({ ...next }) })
}

// On the edit page, arrow keys belong to the form controls.
function step(offset: 1 | -1) {
  const list = items.value
  if (list.length === 0 || route.name === 'note-edit')
    return
  const index = list.findIndex(item => item.id === openId.value)
  const next = index === -1
    ? (offset === 1 ? list[0] : list.at(-1))
    : list[index + offset]
  if (next)
    router.push(noteLink(next.id))
}

defineShortcuts({
  arrowdown: () => step(1),
  arrowup: () => step(-1),
})
</script>

<template>
  <UDashboardPanel
    id="notes-list"
    :default-size="27"
    :min-size="22"
    :max-size="36"
    resizable
    :class="openId && 'max-lg:hidden'"
  >
    <UDashboardNavbar title="Notes">
      <template #leading>
        <UDashboardSidebarCollapse />
      </template>
      <template #trailing>
        <UBadge v-if="notes.data.value" :label="notes.hasNextPage.value ? `${items.length}+` : items.length" variant="subtle" />
      </template>
    </UDashboardNavbar>
    <UDashboardToolbar class="py-2">
      <NoteFilters :filters="filters" sortable @change="applyFilters" />
    </UDashboardToolbar>

    <div class="flex-1 overflow-y-auto">
      <div v-if="notes.error.value" class="p-4">
        <QueryError :error="notes.error.value" @retry="notes.refetch()" />
      </div>
      <div v-else-if="notes.isPending.value" class="divide-y divide-default" role="status" aria-label="Loading notes">
        <div v-for="index in 6" :key="index" class="space-y-2 px-4 py-3 sm:px-6">
          <USkeleton class="h-4 w-3/4" />
          <USkeleton class="h-3 w-1/2" />
        </div>
      </div>
      <UEmpty
        v-else-if="items.length === 0"
        icon="i-pixelarticons-notebook"
        title="No notes match these filters"
        description="Change a filter, or write a note from an MCP client."
        variant="naked"
        class="py-12"
      />
      <template v-else>
        <ul class="divide-y divide-default">
          <NoteListItem v-for="item in items" :key="item.id" :item="item" :to="noteLink(item.id)" :selected="item.id === openId" />
        </ul>
        <div class="flex flex-wrap items-center gap-3 border-t border-default px-4 py-4 sm:px-6">
          <UButton
            v-if="notes.hasNextPage.value"
            label="Show more notes"
            color="neutral"
            variant="outline"
            :loading="notes.isFetchingNextPage.value"
            @click="notes.fetchNextPage()"
          />
          <p class="text-sm text-muted" role="status">
            Showing {{ items.length }} {{ items.length === 1 ? 'note' : 'notes' }}
          </p>
        </div>
      </template>
    </div>
  </UDashboardPanel>

  <RouterView />
</template>
