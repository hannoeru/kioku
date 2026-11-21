<script setup lang="ts">
import type { NoteStatus, NoteType } from '../api/types'
import { formatDateTime } from '../lib/format'
import NoteBadges from './NoteBadges.vue'

export interface NoteRowItem {
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  updated_at: string
  tags?: string[]
  pinned?: boolean
  snippet?: string[]
}

const props = defineProps<{ vault: string, item: NoteRowItem }>()
</script>

<template>
  <li class="row">
    <div class="row-main">
      <RouterLink class="row-title" :to="{ name: 'note', params: { vault: props.vault, id: props.item.id } }">
        {{ props.item.title }}
      </RouterLink>
      <p class="row-path">
        {{ props.item.path }}
      </p>
      <ul v-if="props.item.snippet?.length" class="row-snippet">
        <li v-for="(line, index) in props.item.snippet" :key="index">
          {{ line }}
        </li>
      </ul>
    </div>
    <div class="row-meta">
      <NoteBadges :type="props.item.type" :status="props.item.status" :pinned="props.item.pinned ?? false" :tags="props.item.tags ?? []" />
      <time class="hint tabular" :datetime="props.item.updated_at">{{ formatDateTime(props.item.updated_at) }}</time>
    </div>
  </li>
</template>

<style scoped>
.row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.5rem 1.5rem;
  padding: 0.85rem 0;
  border-block-end: 1px solid var(--rule);
}

.row-title {
  font-weight: 600;
  font-size: 1.05rem;
  color: var(--ink);
  text-decoration: none;
}

.row-title:hover {
  color: var(--ai);
  text-decoration: underline;
}

.row-path {
  margin: 0.15rem 0 0;
  font-size: 0.85rem;
  color: var(--muted);
}

.row-snippet {
  margin: 0.4rem 0 0;
  padding: 0;
  list-style: none;
  font-family: var(--serif);
  font-size: 0.95rem;
  color: var(--ink);
  line-height: 1.7;
}

.row-meta {
  display: flex;
  flex-direction: column;
  align-items: end;
  gap: 0.35rem;
  text-align: end;
}

@media (max-width: 40rem) {
  .row {
    grid-template-columns: 1fr;
  }

  .row-meta {
    align-items: start;
    text-align: start;
  }
}
</style>
