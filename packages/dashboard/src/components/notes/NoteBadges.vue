<script setup lang="ts">
import type { NoteStatus, NoteType } from '../../api/types'

const props = defineProps<{ type: NoteType, status: NoteStatus, pinned: boolean, tags: string[] }>()
</script>

<template>
  <ul class="flex flex-wrap gap-1" aria-label="Note details">
    <li>
      <UBadge :label="props.type" color="neutral" variant="outline" size="sm" />
    </li>
    <li v-if="props.status !== 'active'">
      <UBadge :label="props.status" :color="props.status === 'archived' ? 'warning' : 'neutral'" variant="subtle" size="sm" />
    </li>
    <li v-if="props.pinned">
      <UBadge label="pinned" icon="i-pixelarticons-pin" color="primary" variant="subtle" size="sm" />
    </li>
    <li v-for="tag in props.tags" :key="tag">
      <UBadge :label="`#${tag}`" color="neutral" variant="soft" size="sm" />
    </li>
  </ul>
</template>
