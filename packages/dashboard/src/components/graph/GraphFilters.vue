<script setup lang="ts">
import type { NoteStatus } from '../../api/types'
import type { ColorMode, GraphFilters } from '../../lib/graph/model'
import { computed, shallowRef, watch } from 'vue'
import { noteStatuses, noteTypes } from '../../api/types'

const props = defineProps<{ filters: GraphFilters, matches: number }>()
const emit = defineEmits<{ change: [filters: GraphFilters], find: [] }>()

const ANY = 'any'
const typeItems = [{ label: 'Any type', value: ANY }, ...noteTypes.map(type => ({ label: type, value: type }))]
const statusItems = noteStatuses.map(status => ({ label: status, value: status }))
const colorItems = [
  { label: 'Type', value: 'type' },
  { label: 'Folder', value: 'folder' },
]

function update(patch: Partial<GraphFilters>) {
  emit('change', { ...props.filters, ...patch })
}

const folder = shallowRef(props.filters.folder ?? '')
watch(() => props.filters.folder, (value) => {
  folder.value = value ?? ''
})

const search = shallowRef(props.filters.q ?? '')
watch(() => props.filters.q, (value) => {
  if ((value ?? '') !== search.value)
    search.value = value ?? ''
})
watch(search, (value) => {
  if (value !== (props.filters.q ?? ''))
    update({ q: value || undefined })
})
const type = computed({
  get: () => props.filters.type ?? ANY,
  set: (value: string) => update({ type: noteTypes.find(type => type === value) }),
})
const status = computed({
  get: () => props.filters.status ?? ['active'],
  set: (value: NoteStatus[]) => update({ status: value.length === 0 || (value.length === 1 && value[0] === 'active') ? undefined : value }),
})
const orphans = computed({
  get: () => props.filters.orphans,
  set: (value: boolean) => update({ orphans: value }),
})
const unresolved = computed({
  get: () => props.filters.unresolved,
  set: (value: boolean) => update({ unresolved: value }),
})
const color = computed({
  get: () => props.filters.color,
  set: (value: string | number) => update({ color: value as ColorMode }),
})
</script>

<template>
  <div class="grid gap-4">
    <form role="search" aria-label="Find a note in the graph" class="grid gap-1.5" @submit.prevent="emit('find')">
      <UInput
        v-model="search"
        icon="i-tabler-search"
        placeholder="Find a note"
        aria-label="Find a note"
        autocomplete="off"
        spellcheck="false"
        class="w-full"
      />
      <p v-if="props.filters.q" class="text-xs text-muted" role="status">
        {{ props.matches === 0 ? 'No note matches.' : `${props.matches} ${props.matches === 1 ? 'match' : 'matches'}. Press Enter to go to the best one.` }}
      </p>
    </form>

    <div class="grid gap-2">
      <USelect v-model="type" :items="typeItems" icon="i-tabler-shape" aria-label="Type" class="w-full" />
      <USelect v-model="status" :items="statusItems" multiple icon="i-tabler-circle-dot" aria-label="Status" class="w-full" />
      <form class="w-full" aria-label="Folder" @submit.prevent="update({ folder: folder.trim() || undefined })">
        <UFieldGroup class="w-full">
          <UInput v-model="folder" icon="i-tabler-folder" placeholder="Folder, such as docs/" aria-label="Folder" autocomplete="off" spellcheck="false" class="flex-1" />
          <UButton type="submit" label="Apply" color="neutral" variant="outline" />
        </UFieldGroup>
      </form>
    </div>

    <div class="grid gap-2.5">
      <USwitch v-model="orphans" label="Show notes without links" />
      <USwitch v-model="unresolved" label="Show unresolved links" />
    </div>

    <div class="grid gap-1.5">
      <p id="graph-color-label" class="text-xs text-muted">
        Color by
      </p>
      <UTabs v-model="color" :items="colorItems" :content="false" size="xs" variant="pill" aria-labelledby="graph-color-label" class="w-full" />
    </div>
  </div>
</template>
