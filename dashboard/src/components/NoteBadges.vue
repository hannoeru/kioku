<script setup lang="ts">
import type { NoteStatus, NoteType } from '../api/types'

const props = defineProps<{ type: NoteType, status: NoteStatus, pinned: boolean, tags: string[] }>()
</script>

<template>
  <ul class="badges" aria-label="Note details">
    <li class="badge">
      {{ props.type }}
    </li>
    <li v-if="props.status !== 'active'" class="badge badge-status" :data-status="props.status">
      {{ props.status }}
    </li>
    <li v-if="props.pinned" class="badge badge-pinned">
      pinned
    </li>
    <li v-for="tag in props.tags" :key="tag" class="badge badge-tag">
      #{{ tag }}
    </li>
  </ul>
</template>

<style scoped>
.badges {
  display: flex;
  flex-wrap: wrap;
  gap: 0.3rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.badge {
  padding: 0.05rem 0.5rem;
  border: 1px solid var(--rule);
  border-radius: 999px;
  font-size: 0.8rem;
  color: var(--muted);
  white-space: nowrap;
}

.badge-status {
  border-color: var(--muted);
  color: var(--ink);
}

.badge-status[data-status='archived'] {
  border-style: dashed;
}

.badge-pinned {
  border-color: var(--ai);
  color: var(--ai);
}

.badge-tag {
  border-color: transparent;
  padding-inline: 0.2rem;
}
</style>
