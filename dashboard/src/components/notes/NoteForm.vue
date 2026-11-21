<script setup lang="ts">
import type { NoteType } from '../../api/types'
import { noteTypes } from '../../api/types'

const title = defineModel<string>('title', { required: true })
const type = defineModel<NoteType>('type', { required: true })
const tags = defineModel<string>('tags', { required: true })
const path = defineModel<string>('path', { required: true })
const topicKey = defineModel<string>('topicKey', { required: true })
const pinned = defineModel<boolean>('pinned', { required: true })
const body = defineModel<string>('body', { required: true })

const typeItems = noteTypes.map(value => ({ label: value, value }))
</script>

<template>
  <div class="grid gap-4 sm:grid-cols-2">
    <UFormField label="Title" name="title" required class="sm:col-span-2">
      <UInput v-model="title" maxlength="300" class="w-full" />
    </UFormField>
    <UFormField label="Type" name="type">
      <USelect v-model="type" :items="typeItems" class="w-full" />
    </UFormField>
    <UFormField label="Path" name="path" required>
      <UInput v-model="path" maxlength="300" spellcheck="false" autocomplete="off" class="w-full" />
    </UFormField>
    <UFormField label="Tags" name="tags" help="Separate tags with spaces or commas.">
      <UInput v-model="tags" spellcheck="false" autocomplete="off" class="w-full" />
    </UFormField>
    <UFormField label="Topic key" name="topicKey" help="Leave empty for no topic key.">
      <UInput v-model="topicKey" maxlength="200" spellcheck="false" autocomplete="off" class="w-full" />
    </UFormField>
    <UFormField name="pinned" class="sm:col-span-2">
      <UCheckbox v-model="pinned" label="Pinned" description="Agents load pinned notes first." />
    </UFormField>
    <UFormField label="Text (Markdown)" name="body" class="sm:col-span-2">
      <UTextarea v-model="body" :rows="18" autoresize :maxrows="40" spellcheck="true" class="w-full" :ui="{ base: 'font-mono text-sm leading-relaxed' }" />
    </UFormField>
  </div>
</template>
