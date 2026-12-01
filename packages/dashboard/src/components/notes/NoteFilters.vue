<script setup lang="ts">
import type { ListSort, NoteStatus, NoteType } from '../../api/types'
import { computed, shallowRef, watch } from 'vue'
import { listSorts, noteStatuses, noteTypes } from '../../api/types'

export interface Filters {
  type?: NoteType
  status?: NoteStatus
  path_prefix?: string
  sort?: ListSort
}

const props = defineProps<{ filters: Filters, sortable?: boolean, folderView?: boolean }>()
const emit = defineEmits<{ change: [filters: Filters] }>()

const ANY = 'any'
const sortLabels: Record<ListSort, string> = { updated: 'Last updated', created: 'Created', title: 'Title' }

const typeItems = [{ label: 'Any type', value: ANY }, ...noteTypes.map(type => ({ label: type, value: type }))]
const statusItems = noteStatuses.map(status => ({ label: status, value: status }))
const sortItems = computed(() => listSorts.map(sort => ({
  label: props.folderView ? `Notes: ${sortLabels[sort]}` : sortLabels[sort],
  value: sort,
})))

const prefix = shallowRef(props.filters.path_prefix ?? '')
watch(() => props.filters.path_prefix, (value) => {
  prefix.value = value ?? ''
})

function update(patch: Partial<Filters>) {
  emit('change', { ...props.filters, ...patch })
}

const type = computed({
  get: () => props.filters.type ?? ANY,
  set: (value: string) => update({ type: noteTypes.find(type => type === value) }),
})
const status = computed({
  get: () => props.filters.status ?? 'active',
  set: (value: NoteStatus) => update({ status: value === 'active' ? undefined : value }),
})
const sort = computed({
  get: () => props.filters.sort ?? 'updated',
  set: (value: ListSort) => update({ sort: value === 'updated' ? undefined : value }),
})
</script>

<template>
  <form class="flex w-full flex-wrap items-center gap-2" role="search" aria-label="Filter notes" @submit.prevent="update({ path_prefix: prefix.trim() || undefined })">
    <USelect v-model="type" :items="typeItems" icon="i-tabler-shape" aria-label="Type" class="min-w-32 flex-1" />
    <USelect v-model="status" :items="statusItems" icon="i-tabler-circle-dot" aria-label="Status" class="min-w-32 flex-1" />
    <USelect
      v-if="props.sortable"
      v-model="sort"
      :items="sortItems"
      icon="i-tabler-arrows-sort"
      :aria-label="props.folderView ? 'Sort notes inside folders' : 'Sort by'"
      class="min-w-40 flex-1"
    />
    <UFieldGroup class="min-w-56 basis-full">
      <UInput v-model="prefix" icon="i-tabler-folder" placeholder="Folder, such as projects/" aria-label="Folder" autocomplete="off" spellcheck="false" class="flex-1" />
      <UButton type="submit" label="Apply" color="neutral" variant="outline" />
    </UFieldGroup>
  </form>
</template>
