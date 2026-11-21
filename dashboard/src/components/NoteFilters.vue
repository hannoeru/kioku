<script setup lang="ts">
import type { ListSort, NoteStatus, NoteType } from '../api/types'
import { shallowRef, useId, watch } from 'vue'
import { listSorts, noteStatuses, noteTypes } from '../api/types'

export interface Filters {
  type?: NoteType
  status?: NoteStatus
  path_prefix?: string
  sort?: ListSort
}

const props = defineProps<{ filters: Filters, sortable?: boolean }>()
const emit = defineEmits<{ change: [filters: Filters] }>()

const id = useId()
const prefix = shallowRef(props.filters.path_prefix ?? '')
watch(() => props.filters.path_prefix, (value) => {
  prefix.value = value ?? ''
})

const sortLabels: Record<ListSort, string> = { updated: 'Last updated', created: 'Created', title: 'Title' }

function update(patch: Partial<Filters>) {
  emit('change', { ...props.filters, ...patch })
}

function onSelect(key: 'type' | 'status' | 'sort', event: Event) {
  const value = (event.target as HTMLSelectElement).value
  const defaults = { type: '', status: 'active', sort: 'updated' }
  update({ [key]: value === defaults[key] ? undefined : value })
}
</script>

<template>
  <form class="filters" role="search" aria-label="Filter notes" @submit.prevent="update({ path_prefix: prefix.trim() || undefined })">
    <div>
      <label class="field-label" :for="`${id}-type`">Type</label>
      <select :id="`${id}-type`" class="field" :value="props.filters.type ?? ''" @change="onSelect('type', $event)">
        <option value="">
          Any type
        </option>
        <option v-for="type in noteTypes" :key="type" :value="type">
          {{ type }}
        </option>
      </select>
    </div>
    <div>
      <label class="field-label" :for="`${id}-status`">Status</label>
      <select :id="`${id}-status`" class="field" :value="props.filters.status ?? 'active'" @change="onSelect('status', $event)">
        <option v-for="status in noteStatuses" :key="status" :value="status">
          {{ status }}
        </option>
      </select>
    </div>
    <div v-if="props.sortable">
      <label class="field-label" :for="`${id}-sort`">Sort by</label>
      <select :id="`${id}-sort`" class="field" :value="props.filters.sort ?? 'updated'" @change="onSelect('sort', $event)">
        <option v-for="sort in listSorts" :key="sort" :value="sort">
          {{ sortLabels[sort] }}
        </option>
      </select>
    </div>
    <div class="prefix">
      <label class="field-label" :for="`${id}-prefix`">Folder</label>
      <div class="flex gap-2">
        <input :id="`${id}-prefix`" v-model="prefix" class="field" type="text" placeholder="projects/" autocomplete="off" spellcheck="false">
        <button type="submit" class="btn">
          Apply
        </button>
      </div>
    </div>
  </form>
</template>

<style scoped>
.filters {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9.5rem, 1fr));
  gap: 0.75rem 1rem;
  align-items: end;
}

.prefix {
  grid-column: span 2;
}

@media (max-width: 40rem) {
  .prefix {
    grid-column: auto;
  }
}
</style>
