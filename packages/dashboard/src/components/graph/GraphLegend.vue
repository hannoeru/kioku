<script setup lang="ts">
import type { LegendEntry } from '../../lib/graph/model'
import { UNRESOLVED_KEY } from '../../lib/graph/model'

const props = defineProps<{ entries: LegendEntry[], title: string }>()
</script>

<template>
  <section class="grid gap-1.5" aria-labelledby="graph-legend-title">
    <h2 id="graph-legend-title" class="text-xs text-muted">
      {{ props.title }}
    </h2>
    <ul class="grid gap-1 text-sm">
      <li v-for="entry in props.entries" :key="entry.key" class="flex items-center gap-2">
        <span
          aria-hidden="true"
          class="size-2.5 shrink-0 rounded-full"
          :class="entry.key === UNRESOLVED_KEY && 'border border-dashed bg-transparent'"
          :style="entry.key === UNRESOLVED_KEY ? { borderColor: entry.color } : { backgroundColor: entry.color }"
        />
        <span class="min-w-0 flex-1 truncate text-default">{{ entry.label }}</span>
        <UTooltip v-if="entry.collection" text="Collection">
          <UIcon name="i-tabler-books" class="size-3.5 shrink-0 text-muted" aria-label="Collection" />
        </UTooltip>
        <span class="text-xs text-muted tabular">{{ entry.count }}</span>
      </li>
    </ul>
  </section>
</template>
