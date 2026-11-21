<script setup lang="ts">
import type { LineKind } from '../../lib/diff'
import { computed } from 'vue'
import { foldUnchanged, lineDiff } from '../../lib/diff'

const props = defineProps<{ before: string, after: string, beforeLabel: string, afterLabel: string }>()

const lines = computed(() => lineDiff(props.before, props.after))
const blocks = computed(() => foldUnchanged(lines.value))
const counts = computed(() => ({
  added: lines.value.filter(line => line.kind === 'added').length,
  removed: lines.value.filter(line => line.kind === 'removed').length,
}))

const marks = computed<Record<LineKind, { sign: string, spoken: string }>>(() => ({
  same: { sign: ' ', spoken: '' },
  added: { sign: '+', spoken: `Added in ${props.afterLabel}: ` },
  removed: { sign: '−', spoken: `Only in ${props.beforeLabel}: ` },
}))
</script>

<template>
  <figure class="overflow-hidden rounded-lg border border-default bg-default">
    <figcaption class="flex flex-wrap gap-x-5 gap-y-1 border-b border-default px-3.5 py-2 text-sm">
      <span><span class="inline-block w-5 rounded-sm bg-error/15 text-center" aria-hidden="true">−</span> {{ props.beforeLabel }}</span>
      <span><span class="inline-block w-5 rounded-sm bg-success/15 text-center" aria-hidden="true">+</span> {{ props.afterLabel }}</span>
      <span class="ms-auto text-muted">{{ counts.added }} lines added, {{ counts.removed }} removed</span>
    </figcaption>
    <p v-if="counts.added === 0 && counts.removed === 0" class="px-3 py-2 text-sm text-muted">
      The text is the same.
    </p>
    <div v-else class="overflow-x-auto font-mono text-[0.86rem] leading-relaxed">
      <template v-for="(block, blockIndex) in blocks" :key="blockIndex">
        <details v-if="block.kind === 'folded'">
          <summary class="cursor-pointer bg-elevated/50 px-8 py-0.5 font-sans text-sm text-muted">
            {{ block.lines.length }} unchanged lines
          </summary>
          <div v-for="(line, index) in block.lines" :key="index" class="line pe-4 wrap-anywhere whitespace-pre-wrap">
            <span class="inline-block w-8 text-center text-muted select-none" aria-hidden="true" />{{ line.text }}
          </div>
        </details>
        <template v-else>
          <div
            v-for="(line, index) in block.lines"
            :key="index"
            class="line pe-4 wrap-anywhere whitespace-pre-wrap"
            :class="{ 'bg-success/15': line.kind === 'added', 'bg-error/15': line.kind === 'removed' }"
            :data-kind="line.kind"
          >
            <span class="inline-block w-8 text-center text-muted select-none" aria-hidden="true">{{ marks[line.kind].sign }}</span><span v-if="line.kind !== 'same'" class="sr-only">{{ marks[line.kind].spoken }}</span>{{ line.text || ' ' }}
          </div>
        </template>
      </template>
    </div>
  </figure>
</template>
