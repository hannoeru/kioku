<script setup lang="ts">
import type { CommandPaletteGroup, CommandPaletteItem } from '@nuxt/ui'
import type { DashboardLinks } from '../../navigation'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'
import { computed, onBeforeUnmount, shallowRef, watch } from 'vue'
import { useApi } from '../../api/client'
import { keys } from '../../api/queries'
import { useVault } from '../../composables/useVault'

const props = defineProps<{ links: DashboardLinks }>()

const api = useApi()
const vault = useVault()

const searchTerm = shallowRef('')
const term = shallowRef('')
let timer: ReturnType<typeof setTimeout> | undefined
watch(searchTerm, (value) => {
  clearTimeout(timer)
  timer = setTimeout(() => {
    term.value = value.trim()
  }, 200)
})
onBeforeUnmount(() => clearTimeout(timer))

const results = useQuery(() => ({
  queryKey: [...keys.search(vault.value), 'palette', term.value],
  queryFn: () => api.searchNotes(vault.value, { q: term.value, limit: 8 }),
  enabled: term.value.length > 0,
  placeholderData: keepPreviousData,
}))

const groups = computed<CommandPaletteGroup<CommandPaletteItem>[]>(() => {
  const found = term.value ? results.data.value?.results ?? [] : []
  const groups: CommandPaletteGroup<CommandPaletteItem>[] = []
  if (term.value) {
    groups.push({
      id: 'notes',
      label: 'Notes',
      ignoreFilter: true,
      items: [
        ...found.map(note => ({
          id: note.id,
          label: note.title,
          suffix: note.path,
          icon: 'i-pixelarticons-file-text',
          to: { name: 'note', params: { vault: vault.value, id: note.id } },
        })),
        {
          id: 'search-page',
          label: `Search all notes for “${term.value}”`,
          icon: 'i-pixelarticons-search',
          to: { name: 'search', params: { vault: vault.value }, query: { q: term.value } },
        },
      ],
    })
  }
  groups.push({
    id: 'links',
    label: 'Go to',
    items: [
      ...props.links.main,
      ...props.links.settings.flatMap(link => link.children ?? []),
    ].map(link => ({ label: link.label, icon: link.icon, to: link.to })),
  })
  return groups
})
</script>

<template>
  <UDashboardSearch
    v-model:search-term="searchTerm"
    :groups="groups"
    :loading="results.isFetching.value"
    placeholder="Search notes by words or meaning…"
    title="Search notes"
    description="Find a note, or go to a page"
  />
</template>
