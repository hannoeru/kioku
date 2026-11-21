<script setup lang="ts">
import type { EditNoteResponse, Note } from '../api/types'
import type { NoteFields } from '../lib/edit'
import { useMutation } from '@tanstack/vue-query'
import { computed, reactive, shallowRef, watch } from 'vue'
import { useApi } from '../api/client'
import { useNoteChanged } from '../api/queries'
import DiffView from '../components/DiffView.vue'
import NoteForm from '../components/NoteForm.vue'
import QueryError from '../components/QueryError.vue'
import { editOps, noteFields } from '../lib/edit'
import { parseTags } from '../lib/format'

const props = defineProps<{ note: Note, vault: string }>()

const api = useApi()
const noteChanged = useNoteChanged()

interface Draft { title: string, type: Note['type'], tags: string, path: string, topicKey: string, pinned: boolean, body: string }

function draftOf(note: Note): Draft {
  return { title: note.title, type: note.type, tags: note.tags.join(' '), path: note.path, topicKey: note.topic_key ?? '', pinned: note.pinned, body: note.body }
}

const base = shallowRef<Note>(props.note)
const draft = reactive<Draft>(draftOf(props.note))
const conflict = shallowRef<Note>()
const outcome = shallowRef<EditNoteResponse>()

const fields = computed<NoteFields>(() => ({
  title: draft.title.trim(),
  type: draft.type,
  tags: parseTags(draft.tags),
  path: draft.path.trim(),
  topic_key: draft.topicKey.trim() || null,
  pinned: draft.pinned,
  body: draft.body,
}))
const ops = computed(() => editOps(noteFields(base.value), fields.value))

watch(() => props.note, (note) => {
  if (conflict.value || note.version === base.value.version)
    return
  const untouched = editOps(noteFields(base.value), fields.value).length === 0
  base.value = note
  if (untouched)
    Object.assign(draft, draftOf(note))
})

const save = useMutation({
  mutationFn: () => api.editNote(props.vault, props.note.id, { if_version: base.value.version, ops: ops.value }),
  onSuccess: async (result) => {
    outcome.value = result
    if (result.status === 'conflict') {
      conflict.value = result.current
      return
    }
    if (result.status === 'updated' || result.status === 'unchanged')
      await noteChanged(props.vault, props.note.id)
  },
})

function submit() {
  outcome.value = undefined
  if (ops.value.length > 0)
    save.mutate()
}

function keepMine() {
  if (!conflict.value)
    return
  base.value = conflict.value
  conflict.value = undefined
  submit()
}

function takeCurrent() {
  if (!conflict.value)
    return
  base.value = conflict.value
  Object.assign(draft, draftOf(conflict.value))
  conflict.value = undefined
  outcome.value = undefined
}

function discard() {
  Object.assign(draft, draftOf(base.value))
  outcome.value = undefined
}
</script>

<template>
  <form class="edit" aria-label="Edit note" novalidate @submit.prevent="submit">
    <section v-if="conflict" class="conflict panel" role="alert" aria-labelledby="conflict-title">
      <h2 id="conflict-title" class="m-0 text-lg">
        This note changed while you were editing
      </h2>
      <p class="mt-2">
        It is now version {{ conflict.version }}. Your changes are not saved. Compare the current text with yours, then choose.
      </p>
      <DiffView :before="conflict.body" :after="draft.body" :before-label="`Current text (version ${conflict.version})`" after-label="Your text" />
      <details class="mt-3">
        <summary>Show the current text</summary>
        <pre class="current">{{ conflict.body }}</pre>
      </details>
      <div class="actions">
        <button type="button" class="btn-primary" :disabled="save.isPending.value" @click="keepMine">
          Save my version over version {{ conflict.version }}
        </button>
        <button type="button" class="btn" @click="takeCurrent">
          Use the current text
        </button>
      </div>
    </section>

    <NoteForm
      v-model:title="draft.title"
      v-model:type="draft.type"
      v-model:tags="draft.tags"
      v-model:path="draft.path"
      v-model:topic-key="draft.topicKey"
      v-model:pinned="draft.pinned"
      v-model:body="draft.body"
    />

    <div class="actions" aria-live="polite">
      <button type="submit" class="btn-primary" :disabled="save.isPending.value || ops.length === 0 || !!conflict">
        {{ save.isPending.value ? 'Saving…' : 'Save changes' }}
      </button>
      <button type="button" class="btn" :disabled="ops.length === 0" @click="discard">
        Discard changes
      </button>
      <span v-if="ops.length === 0 && !outcome" class="hint">No changes yet.</span>
      <span v-else-if="outcome?.status === 'updated'" role="status">Saved. This is now version {{ outcome.version }}.</span>
      <span v-else-if="outcome?.status === 'unchanged'" role="status">The server already had this text. Nothing changed.</span>
    </div>
    <div v-if="outcome?.status === 'rejected'" class="panel border-shu bg-shusoft p-4" role="alert">
      <p class="m-0">
        Not saved: {{ outcome.message }}
      </p>
      <p class="hint mt-1 mb-0">
        Remove the secret from the text, then save again. Rules: {{ outcome.rules.join(', ') }}
      </p>
    </div>
    <QueryError v-if="save.error.value" :error="save.error.value" @retry="submit" />
  </form>
</template>

<style scoped>
.edit {
  display: grid;
  gap: 1.5rem;
  max-width: 56rem;
}

.conflict {
  padding: 1.25rem;
  border-color: var(--shu);
}

.current {
  max-height: 20rem;
  overflow: auto;
  padding: 0.75rem;
  background: var(--paper);
  white-space: pre-wrap;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  margin-block-start: 1rem;
}
</style>
