<script setup lang="ts">
import type { SearchMode } from '../api/types'
import { reactive, useId, watch } from 'vue'
import { searchModes } from '../api/types'

export interface SearchInput {
  q: string
  mode: SearchMode
  tags: string
  since: string
}

const props = defineProps<{ value: SearchInput }>()
const emit = defineEmits<{ search: [input: SearchInput] }>()

const id = useId()
const draft = reactive<SearchInput>({ ...props.value })
watch(() => props.value, (value) => {
  Object.assign(draft, value)
})

const modeLabels: Record<SearchMode, { label: string, hint: string }> = {
  auto: { label: 'Auto', hint: 'Words and meaning together, when meaning search is available' },
  keyword: { label: 'Keyword', hint: 'Exact words only' },
  semantic: { label: 'Meaning', hint: 'Similar meaning, also across languages' },
}
</script>

<template>
  <form class="search" role="search" aria-label="Search notes" @submit.prevent="emit('search', { ...draft, q: draft.q.trim() })">
    <div class="query">
      <label class="field-label" :for="`${id}-q`">Search for</label>
      <div class="flex gap-2">
        <input :id="`${id}-q`" v-model="draft.q" class="field" type="search" required maxlength="1000" autocomplete="off" enterkeyhint="search">
        <button type="submit" class="btn-primary">
          Search
        </button>
      </div>
    </div>
    <fieldset class="modes">
      <legend class="field-label">
        Search mode
      </legend>
      <label v-for="mode in searchModes" :key="mode" class="mode">
        <input v-model="draft.mode" type="radio" :name="`${id}-mode`" :value="mode" :aria-describedby="`${id}-${mode}-hint`">
        <span>{{ modeLabels[mode].label }}</span>
        <span :id="`${id}-${mode}-hint`" class="hint">{{ modeLabels[mode].hint }}</span>
      </label>
    </fieldset>
    <div>
      <label class="field-label" :for="`${id}-tags`">Tags</label>
      <input :id="`${id}-tags`" v-model="draft.tags" class="field" type="text" placeholder="kioku cloudflare" autocomplete="off" spellcheck="false">
    </div>
    <div>
      <label class="field-label" :for="`${id}-since`">Changed since</label>
      <input :id="`${id}-since`" v-model="draft.since" class="field" type="date">
    </div>
  </form>
</template>

<style scoped>
.search {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr));
  gap: 1rem;
}

.query,
.modes {
  grid-column: 1 / -1;
}

.modes {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1.5rem;
  margin: 0;
  padding: 0;
  border: 0;
}

.modes legend {
  padding: 0;
  margin-block-end: 0.25rem;
}

.mode {
  display: grid;
  grid-template-columns: auto 1fr;
  column-gap: 0.4rem;
  align-items: baseline;
  align-content: start;
  max-width: 16rem;
  cursor: pointer;
}

.mode .hint {
  grid-column: 2;
}
</style>
