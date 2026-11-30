<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { NoteLang, NoteStatus, NoteType } from '../../api/types'
import { computed } from 'vue'
import { formatDateTime } from '../../lib/format'
import NoteBadges from './NoteBadges.vue'

interface NoteListEntry {
  id: string
  title: string
  type: NoteType
  path: string
  status: NoteStatus
  updated_at: string
  tags?: string[]
  pinned?: boolean
  snippet?: string[]
  lang?: NoteLang | null
}

const props = defineProps<{ item: NoteListEntry, to: RouteLocationRaw, selected?: boolean }>()
const lang = computed(() => props.item.lang ?? undefined)
</script>

<template>
  <li>
    <RouterLink
      :to="props.to"
      class="block border-s-2 px-4 py-3 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-6"
      :class="props.selected ? 'border-primary bg-primary/10' : 'border-transparent hover:border-primary hover:bg-primary/5'"
      :aria-current="props.selected ? 'page' : undefined"
    >
      <span class="flex items-baseline justify-between gap-3">
        <span class="min-w-0 truncate font-semibold text-highlighted" :lang="lang">{{ props.item.title }}</span>
        <time class="shrink-0 text-xs text-muted tabular" :datetime="props.item.updated_at">{{ formatDateTime(props.item.updated_at) }}</time>
      </span>
      <span class="mt-0.5 block truncate text-muted">{{ props.item.path }}</span>
      <span v-if="props.item.snippet?.length" class="mt-1.5 block space-y-0.5 font-serif text-[0.95rem] leading-relaxed text-default" :lang="lang">
        <span v-for="(line, index) in props.item.snippet" :key="index" class="block">{{ line }}</span>
      </span>
      <NoteBadges class="mt-2" :type="props.item.type" :status="props.item.status" :pinned="props.item.pinned ?? false" :tags="props.item.tags ?? []" />
    </RouterLink>
  </li>
</template>
