<script setup lang="ts">
import type { NoteVersionResponse } from '../api/types'
import { computed } from 'vue'

type Version = NoteVersionResponse['version']

const props = defineProps<{ before: Version, after: Version }>()

const fields = [
  { key: 'title', label: 'Title' },
  { key: 'type', label: 'Type' },
  { key: 'status', label: 'Status' },
  { key: 'path', label: 'Path' },
  { key: 'topic_key', label: 'Topic key' },
  { key: 'tags', label: 'Tags' },
] as const

function show(version: Version, key: (typeof fields)[number]['key']): string {
  const value = version[key]
  if (Array.isArray(value))
    return value.length ? value.map(tag => `#${tag}`).join(' ') : 'None'
  return value ?? 'None'
}

const changes = computed(() => fields
  .map(field => ({ ...field, before: show(props.before, field.key), after: show(props.after, field.key) }))
  .filter(change => change.before !== change.after))
</script>

<template>
  <table v-if="changes.length" class="changes">
    <caption class="visually-hidden">
      Details that changed between the two versions
    </caption>
    <thead>
      <tr>
        <th scope="col">
          Detail
        </th>
        <th scope="col">
          Version {{ props.before.version }}
        </th>
        <th scope="col">
          Version {{ props.after.version }}
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="change in changes" :key="change.key">
        <th scope="row">
          {{ change.label }}
        </th>
        <td class="removed">
          {{ change.before }}
        </td>
        <td class="added">
          {{ change.after }}
        </td>
      </tr>
    </tbody>
  </table>
</template>

<style scoped>
.changes {
  width: 100%;
  margin-block-end: 1rem;
  border-collapse: collapse;
  font-size: 0.92rem;
}

.changes :is(th, td) {
  padding: 0.4rem 0.75rem;
  border: 1px solid var(--rule);
  text-align: start;
}

.changes thead th {
  color: var(--muted);
  font-weight: 600;
}

.removed {
  background: var(--diff-del);
}

.added {
  background: var(--diff-add);
}
</style>
