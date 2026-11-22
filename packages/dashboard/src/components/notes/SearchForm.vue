<script setup lang="ts">
import type { SearchMode } from '../../api/types'
import { reactive, watch } from 'vue'
import * as z from 'zod'
import { searchModes } from '../../api/types'

export interface SearchInput {
  q: string
  mode: SearchMode
  tags: string
  since: string
}

const props = defineProps<{ value: SearchInput }>()
const emit = defineEmits<{ search: [input: SearchInput] }>()

const schema = z.object({
  q: z.string().trim().min(1, 'Type what you are looking for.').max(1000),
  mode: z.enum(searchModes),
  tags: z.string(),
  since: z.string(),
})

const draft = reactive<SearchInput>({ ...props.value })
watch(() => props.value, (value) => {
  Object.assign(draft, value)
})

const modeItems: { value: SearchMode, label: string, description: string }[] = [
  { value: 'auto', label: 'Auto', description: 'Words and meaning together, when meaning search is available' },
  { value: 'keyword', label: 'Keyword', description: 'Exact words only' },
  { value: 'semantic', label: 'Meaning', description: 'Similar meaning, also across languages' },
]
</script>

<template>
  <UForm :schema="schema" :state="draft" class="grid gap-4" role="search" aria-label="Search notes" @submit="emit('search', { ...draft, q: draft.q.trim() })">
    <UFormField label="Search for" name="q">
      <UFieldGroup class="w-full">
        <UInput v-model="draft.q" type="search" maxlength="1000" autocomplete="off" enterkeyhint="search" icon="i-pixelarticons-search" class="flex-1" size="lg" />
        <UButton type="submit" label="Search" size="lg" />
      </UFieldGroup>
    </UFormField>
    <UFormField label="Search mode" name="mode">
      <URadioGroup v-model="draft.mode" :items="modeItems" orientation="horizontal" variant="card" :ui="{ fieldset: 'flex-wrap', item: 'flex-1 min-w-48', description: 'text-toned' }" />
    </UFormField>
    <div class="grid gap-4 sm:grid-cols-2">
      <UFormField label="Tags" name="tags" help="Separate tags with spaces or commas.">
        <UInput v-model="draft.tags" placeholder="kioku cloudflare" autocomplete="off" spellcheck="false" class="w-full" />
      </UFormField>
      <UFormField label="Changed since" name="since">
        <UInput v-model="draft.since" type="date" class="w-full" />
      </UFormField>
    </div>
  </UForm>
</template>
