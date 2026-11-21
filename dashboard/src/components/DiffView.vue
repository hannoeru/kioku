<script setup lang="ts">
import type { LineKind } from '../lib/diff'
import { computed } from 'vue'
import { foldUnchanged, lineDiff } from '../lib/diff'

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
  <figure class="diff">
    <figcaption class="caption">
      <span><span class="key key-removed" aria-hidden="true">−</span> {{ props.beforeLabel }}</span>
      <span><span class="key key-added" aria-hidden="true">+</span> {{ props.afterLabel }}</span>
      <span class="hint">{{ counts.added }} lines added, {{ counts.removed }} removed</span>
    </figcaption>
    <p v-if="counts.added === 0 && counts.removed === 0" class="hint px-3">
      The text is the same.
    </p>
    <div v-else class="lines">
      <template v-for="(block, blockIndex) in blocks" :key="blockIndex">
        <details v-if="block.kind === 'folded'" class="folded">
          <summary>{{ block.lines.length }} unchanged lines</summary>
          <div v-for="(line, index) in block.lines" :key="index" class="line">
            <span class="sign" aria-hidden="true" />{{ line.text }}
          </div>
        </details>
        <template v-else>
          <div v-for="(line, index) in block.lines" :key="index" class="line" :data-kind="line.kind">
            <span class="sign" aria-hidden="true">{{ marks[line.kind].sign }}</span><span v-if="line.kind !== 'same'" class="visually-hidden">{{ marks[line.kind].spoken }}</span>{{ line.text || ' ' }}
          </div>
        </template>
      </template>
    </div>
  </figure>
</template>

<style scoped>
.diff {
  margin: 0;
  border: 1px solid var(--rule);
  border-radius: 0.5rem;
  background: var(--surface);
  overflow: hidden;
}

.caption {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.25rem;
  padding: 0.6rem 0.85rem;
  border-block-end: 1px solid var(--rule);
  font-size: 0.9rem;
}

.caption .hint {
  margin-inline-start: auto;
}

.key {
  display: inline-block;
  width: 1.2em;
  text-align: center;
  border-radius: 0.2rem;
}

.key-added {
  background: var(--diff-add);
}

.key-removed {
  background: var(--diff-del);
}

.lines {
  overflow-x: auto;
  font-family: var(--mono);
  font-size: 0.86rem;
  line-height: 1.6;
}

.line {
  padding-inline-end: 1rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.line[data-kind='added'] {
  background: var(--diff-add);
}

.line[data-kind='removed'] {
  background: var(--diff-del);
}

.sign {
  display: inline-block;
  width: 2rem;
  text-align: center;
  color: var(--muted);
  user-select: none;
}

.folded > summary {
  padding: 0.2rem 2rem;
  color: var(--muted);
  font-family: var(--sans);
  cursor: pointer;
  background: var(--paper);
}
</style>
