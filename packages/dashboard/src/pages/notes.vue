<script setup lang="ts">
import type { Filters } from '../components/notes/NoteFilters.vue'
import { useInfiniteQuery, useQuery } from '@tanstack/vue-query'
import { computed, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import { listSorts, noteStatuses, noteTypes } from '../api/types'
import NoteFilters from '../components/notes/NoteFilters.vue'
import NoteFolderTree from '../components/notes/NoteFolderTree.vue'
import NoteListItem from '../components/notes/NoteListItem.vue'
import QueryError from '../components/QueryError.vue'
import { ancestorFolders, buildFolderTree, collectAllFolderPaths, flattenVisibleNoteIds } from '../lib/folders'
import { cleanQuery, queryChoice, queryText } from '../lib/route-query'

const notesViews = ['list', 'folders'] as const
type NotesView = (typeof notesViews)[number]

const api = useApi()
const route = useRoute()
const router = useRouter()

const openId = computed(() => typeof route.params.id === 'string' ? route.params.id : undefined)
const view = computed<NotesView>(() => queryChoice(route.query.view, notesViews) ?? 'list')

const filters = computed<Filters>(() => ({
  type: queryChoice(route.query.type, noteTypes),
  status: queryChoice(route.query.status, noteStatuses),
  path_prefix: queryText(route.query.path_prefix),
  sort: queryChoice(route.query.sort, listSorts),
}))

const notes = useInfiniteQuery(() => ({
  queryKey: [...keys.notes, filters.value],
  queryFn: ({ pageParam }) => api.listNotes({ ...filters.value, cursor: pageParam, limit: 50 }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: last => last.next_cursor ?? undefined,
  enabled: view.value === 'list',
}))

const folders = useQuery(() => ({
  queryKey: [...keys.folders, filters.value],
  queryFn: () => api.folders(filters.value),
  enabled: view.value === 'folders',
}))

const items = computed(() => notes.data.value?.pages.flatMap(page => page.items) ?? [])
const folderTree = computed(() => folders.data.value ? buildFolderTree(folders.data.value) : [])

const expanded = shallowRef<ReadonlySet<string>>(new Set())
const foldersInitialized = shallowRef(false)
const lastAutoExpandedKey = shallowRef<string | undefined>(undefined)

watch(
  [() => filters.value.type, () => filters.value.status, () => filters.value.path_prefix],
  () => {
    foldersInitialized.value = false
    lastAutoExpandedKey.value = undefined
    expanded.value = new Set()
  },
)

watch([() => folders.data.value, openId], ([data, id]) => {
  if (!data)
    return
  const next = new Set(expanded.value)
  let changed = false

  if (!foldersInitialized.value && data.items.length > 0) {
    foldersInitialized.value = true
    const topFolders = folderTree.value.filter(node => node.kind === 'folder')
    if (data.items.length <= 50 && topFolders.length <= 8) {
      for (const folder of topFolders) {
        if (!next.has(folder.path)) {
          next.add(folder.path)
          changed = true
        }
      }
    }
  }

  if (id) {
    const active = data.items.find(item => item.id === id)
    if (active) {
      const autoKey = `${active.id}:${active.path}`
      if (lastAutoExpandedKey.value !== autoKey) {
        lastAutoExpandedKey.value = autoKey
        for (const ancestor of ancestorFolders(active.path)) {
          if (!next.has(ancestor)) {
            next.add(ancestor)
            changed = true
          }
        }
      }
    }
  }
  else {
    lastAutoExpandedKey.value = undefined
  }

  if (changed)
    expanded.value = next
}, { immediate: true })

function toggleFolder(path: string) {
  const next = new Set(expanded.value)
  if (next.has(path))
    next.delete(path)
  else
    next.add(path)
  expanded.value = next
}

function expandAllFolders() {
  expanded.value = new Set(collectAllFolderPaths(folderTree.value))
}

function collapseAllFolders() {
  expanded.value = new Set()
}

function viewQuery(nextView: NotesView, nextFilters: Filters = filters.value) {
  return cleanQuery({
    ...nextFilters,
    view: nextView === 'folders' ? 'folders' : undefined,
  })
}

function noteLink(id: string) {
  return { name: 'note', params: { id }, query: route.query }
}

function applyFilters(next: Filters) {
  router.push({ name: 'notes', query: viewQuery(view.value, next) })
}

function setView(next: NotesView) {
  if (next === view.value)
    return
  const query = viewQuery(next)
  if (openId.value && route.name)
    router.replace({ name: route.name, params: route.params, query })
  else
    router.replace({ name: 'notes', query })
}

// On the edit page, arrow keys belong to the form controls.
function step(offset: 1 | -1) {
  if (route.name === 'note-edit')
    return
  const ids = view.value === 'folders'
    ? flattenVisibleNoteIds(folderTree.value, expanded.value)
    : items.value.map(item => item.id)
  if (ids.length === 0)
    return
  const index = openId.value ? ids.indexOf(openId.value) : -1
  if (view.value === 'folders' && openId.value && index === -1)
    return
  const nextId = index === -1
    ? (offset === 1 ? ids[0] : ids.at(-1))
    : ids[index + offset]
  if (nextId)
    router.push(noteLink(nextId))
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
        <UBadge
          v-if="view === 'list' && notes.data.value"
          :label="notes.hasNextPage.value ? `${items.length}+` : items.length"
          variant="subtle"
        />
        <UBadge
          v-else-if="view === 'folders' && folders.data.value"
          :label="folders.data.value.truncated ? `${folders.data.value.items.length}+` : folders.data.value.total"
          variant="subtle"
        />
      </template>
      <template #right>
        <UFieldGroup size="xs" role="group" aria-label="Notes view" class="shrink-0">
          <UButton
            label="List"
            icon="i-tabler-list"
            size="xs"
            :color="view === 'list' ? 'primary' : 'neutral'"
            :variant="view === 'list' ? 'solid' : 'outline'"
            :aria-pressed="view === 'list'"
            @click="setView('list')"
          />
          <UButton
            label="Folders"
            icon="i-tabler-folders"
            size="xs"
            :color="view === 'folders' ? 'primary' : 'neutral'"
            :variant="view === 'folders' ? 'solid' : 'outline'"
            :aria-pressed="view === 'folders'"
            @click="setView('folders')"
          />
        </UFieldGroup>
      </template>
    </UDashboardNavbar>
    <UDashboardToolbar class="py-2">
      <NoteFilters :filters="filters" sortable :folder-view="view === 'folders'" @change="applyFilters" />
    </UDashboardToolbar>

    <div class="flex-1 overflow-y-auto">
      <template v-if="view === 'list'">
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
          icon="i-tabler-notebook"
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
      </template>

      <template v-else>
        <div v-if="folders.error.value" class="p-4">
          <QueryError :error="folders.error.value" @retry="folders.refetch()" />
        </div>
        <div v-else-if="folders.isPending.value" class="space-y-2 px-3 py-3 sm:px-4" role="status" aria-label="Loading folders">
          <div v-for="index in 6" :key="index" class="flex items-center gap-2" :class="index % 2 === 0 && 'ps-5'">
            <USkeleton class="size-4 shrink-0" />
            <USkeleton class="h-4" :class="index % 2 === 0 ? 'w-2/3' : 'w-1/2'" />
          </div>
        </div>
        <UEmpty
          v-else-if="folders.data.value && folders.data.value.items.length === 0"
          icon="i-tabler-folder"
          title="No notes match these filters"
          description="Change a filter, or write a note from an MCP client."
          variant="naked"
          class="py-12"
        />
        <NoteFolderTree
          v-else-if="folders.data.value"
          :nodes="folderTree"
          :expanded="expanded"
          :total="folders.data.value.total"
          :shown="folders.data.value.items.length"
          :truncated="folders.data.value.truncated"
          :open-id="openId"
          :note-link="noteLink"
          @toggle="toggleFolder"
          @expand-all="expandAllFolders"
          @collapse-all="collapseAllFolders"
        />
      </template>
    </div>
  </UDashboardPanel>

  <RouterView />
</template>
