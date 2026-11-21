<script setup lang="ts">
import type { NoteVersionResponse } from '../../api/types'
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
  <table v-if="changes.length" class="changes w-full border-collapse text-sm">
    <caption class="sr-only">
      Details that changed between the two versions
    </caption>
    <thead>
      <tr class="text-muted">
        <th scope="col" class="border border-default px-3 py-1.5 text-start font-semibold">
          Detail
        </th>
        <th scope="col" class="border border-default px-3 py-1.5 text-start font-semibold">
          Version {{ props.before.version }}
        </th>
        <th scope="col" class="border border-default px-3 py-1.5 text-start font-semibold">
          Version {{ props.after.version }}
        </th>
      </tr>
    </thead>
    <tbody>
      <tr v-for="change in changes" :key="change.key">
        <th scope="row" class="border border-default px-3 py-1.5 text-start font-medium">
          {{ change.label }}
        </th>
        <td class="border border-default bg-error/10 px-3 py-1.5">
          {{ change.before }}
        </td>
        <td class="border border-default bg-success/10 px-3 py-1.5">
          {{ change.after }}
        </td>
      </tr>
    </tbody>
  </table>
</template>
