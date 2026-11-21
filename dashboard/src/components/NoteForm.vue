<script setup lang="ts">
import type { NoteType } from '../api/types'
import { useId } from 'vue'
import { noteTypes } from '../api/types'

const title = defineModel<string>('title', { required: true })
const type = defineModel<NoteType>('type', { required: true })
const tags = defineModel<string>('tags', { required: true })
const path = defineModel<string>('path', { required: true })
const topicKey = defineModel<string>('topicKey', { required: true })
const pinned = defineModel<boolean>('pinned', { required: true })
const body = defineModel<string>('body', { required: true })

const id = useId()
</script>

<template>
  <div class="form">
    <div class="wide">
      <label class="field-label" :for="`${id}-title`">Title</label>
      <input :id="`${id}-title`" v-model="title" class="field" type="text" required maxlength="300">
    </div>
    <div>
      <label class="field-label" :for="`${id}-type`">Type</label>
      <select :id="`${id}-type`" v-model="type" class="field">
        <option v-for="option in noteTypes" :key="option" :value="option">
          {{ option }}
        </option>
      </select>
    </div>
    <div>
      <label class="field-label" :for="`${id}-path`">Path</label>
      <input :id="`${id}-path`" v-model="path" class="field" type="text" required maxlength="300" spellcheck="false" autocomplete="off">
    </div>
    <div>
      <label class="field-label" :for="`${id}-tags`">Tags</label>
      <input :id="`${id}-tags`" v-model="tags" class="field" type="text" spellcheck="false" autocomplete="off" :aria-describedby="`${id}-tags-hint`">
      <p :id="`${id}-tags-hint`" class="hint mt-1 mb-0">
        Separate tags with spaces or commas.
      </p>
    </div>
    <div>
      <label class="field-label" :for="`${id}-topic`">Topic key</label>
      <input :id="`${id}-topic`" v-model="topicKey" class="field" type="text" maxlength="200" spellcheck="false" autocomplete="off" :aria-describedby="`${id}-topic-hint`">
      <p :id="`${id}-topic-hint`" class="hint mt-1 mb-0">
        Leave empty for no topic key.
      </p>
    </div>
    <label class="pin">
      <input v-model="pinned" type="checkbox">
      Pinned (agents load pinned notes first)
    </label>
    <div class="wide">
      <label class="field-label" :for="`${id}-body`">Text (Markdown)</label>
      <textarea :id="`${id}-body`" v-model="body" class="field body" rows="18" spellcheck="true" />
    </div>
  </div>
</template>

<style scoped>
.form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: 1rem 1.25rem;
}

.wide,
.pin {
  grid-column: 1 / -1;
}

.pin {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.body {
  font-family: var(--mono);
  font-size: 0.92rem;
  line-height: 1.6;
  resize: vertical;
  min-height: 16rem;
}
</style>
