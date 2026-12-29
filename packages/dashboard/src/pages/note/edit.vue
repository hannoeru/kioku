<script setup lang="ts">
import type { EditNoteResponse, Note } from '../../api/types'
import type { NoteFields } from '../../lib/edit'
import { useMutation } from '@tanstack/vue-query'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, shallowRef, useTemplateRef, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import * as z from 'zod'
import { useApi } from '../../api/client'
import { useNoteChanged } from '../../api/queries'
import { noteTypes } from '../../api/types'
import DiffView from '../../components/history/DiffView.vue'
import NoteForm from '../../components/notes/NoteForm.vue'
import QueryError from '../../components/QueryError.vue'
import { changedFields, editOps, fieldLabels, noteFields, rebaseDraft } from '../../lib/edit'
import { parseTags } from '../../lib/format'

const props = defineProps<{ note: Note }>()

const api = useApi()
const toast = useToast()
const noteChanged = useNoteChanged()

const schema = z.object({
  title: z.string().trim().min(1, 'Give the note a title.').max(300),
  type: z.enum(noteTypes),
  tags: z.string(),
  path: z.string().trim().min(1, 'Give the note a path.').max(300),
  topicKey: z.string().trim().max(200),
  pinned: z.boolean(),
  body: z.string(),
})
type Draft = z.output<typeof schema>

function draftOf(note: NoteFields): Draft {
  return { title: note.title, type: note.type, tags: note.tags.join(' '), path: note.path, topicKey: note.topic_key ?? '', pinned: note.pinned, body: note.body }
}

type EditBase = Omit<Note, 'lang'>

const base = shallowRef<EditBase>(props.note)
const draft = reactive<Draft>(draftOf(props.note))
const conflict = shallowRef<EditBase>()
const outcome = shallowRef<EditNoteResponse>()
const conflictPanel = useTemplateRef<HTMLElement>('conflictPanel')

watch(conflict, async (current) => {
  if (!current)
    return
  await nextTick()
  conflictPanel.value?.scrollIntoView({ block: 'start', behavior: 'smooth' })
})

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

/** A newer version moves the edit base only when the draft has no changes or when it is this page's own save. Otherwise the save keeps the old if_version, and the server answers with a conflict. https://github.com/hannoeru/kioku/blob/main/packages/dashboard/test/journeys.test.ts */
const savedVersion = shallowRef<number>()
watch(() => props.note, (note) => {
  if (conflict.value || note.version === base.value.version)
    return
  if (note.version === savedVersion.value) {
    base.value = note
    return
  }
  if (ops.value.length === 0) {
    base.value = note
    Object.assign(draft, draftOf(note))
  }
})

const save = useMutation({
  mutationFn: () => api.editNote(props.note.id, { if_version: base.value.version, ops: ops.value }),
  onSuccess: async (result) => {
    outcome.value = result
    if (result.status === 'conflict') {
      conflict.value = result.current
      return
    }
    if (result.status === 'rejected' || result.status === 'tombstoned')
      return
    if (result.status === 'updated') {
      savedVersion.value = result.version
      toast.add({ title: `Saved. This is now version ${result.version}.`, color: 'success', icon: 'i-tabler-check' })
    }
    else {
      toast.add({ title: 'The server already had this text. Nothing changed.', icon: 'i-tabler-info-square-rounded' })
    }
    await noteChanged(props.note.id)
  },
})

const theirChanges = computed(() => conflict.value ? changedFields(noteFields(base.value), noteFields(conflict.value)) : [])
const myChanges = computed(() => conflict.value ? changedFields(noteFields(base.value), fields.value) : [])
const listFields = (list: (keyof NoteFields)[]) => list.map(field => fieldLabels[field]).join(', ')

function submit() {
  outcome.value = undefined
  if (ops.value.length > 0)
    save.mutate()
}

function keepMine() {
  if (!conflict.value)
    return
  const current = noteFields(conflict.value)
  Object.assign(draft, draftOf(rebaseDraft(noteFields(base.value), fields.value, current)))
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

const unsaved = computed(() => ops.value.length > 0 && !save.isPending.value)
const leaveMessage = 'Leave the editor? Your changes are not saved.'

function confirmLeave() {
  return !unsaved.value || window.confirm(leaveMessage)
}
function onBeforeUnload(event: BeforeUnloadEvent) {
  if (unsaved.value)
    event.preventDefault()
}
onBeforeRouteLeave(confirmLeave)
onBeforeRouteUpdate((to, from) => to.params.id === from.params.id || confirmLeave())
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

function discard() {
  base.value = props.note
  Object.assign(draft, draftOf(props.note))
  outcome.value = undefined
}
</script>

<template>
  <UForm v-if="!props.note.read_only" :schema="schema" :state="draft" class="grid max-w-4xl gap-6" aria-label="Edit note" @submit="submit">
    <section v-if="conflict" ref="conflictPanel" class="grid gap-3 rounded-lg border border-error/40 bg-error/5 p-4" role="alert" aria-labelledby="conflict-title">
      <h2 id="conflict-title" class="text-lg font-semibold text-highlighted">
        This note changed while you were editing
      </h2>
      <p>
        It is now version {{ conflict.version }}. Your changes are not saved. Compare the current text with yours, then choose.
      </p>
      <ul class="list-inside list-disc text-sm">
        <li v-if="theirChanges.length > 0">
          Version {{ conflict.version }} changed: {{ listFields(theirChanges) }}.
        </li>
        <li v-if="myChanges.length > 0">
          You changed: {{ listFields(myChanges) }}. “Save my version” saves only these and keeps the other changes of version {{ conflict.version }}.
        </li>
      </ul>
      <DiffView :before="conflict.body" :after="draft.body" :before-label="`Current text (version ${conflict.version})`" after-label="Your text" />
      <details>
        <summary class="cursor-pointer text-sm text-muted">
          Show the current text
        </summary>
        <pre class="current mt-2 max-h-80 overflow-auto rounded-md bg-default p-3 font-mono text-sm whitespace-pre-wrap">{{ conflict.body }}</pre>
      </details>
      <div class="flex flex-wrap gap-2">
        <UButton :label="`Save my version over version ${conflict.version}`" :loading="save.isPending.value" @click="keepMine" />
        <UButton label="Use the current text" color="neutral" variant="outline" @click="takeCurrent" />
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

    <div class="flex flex-wrap items-center gap-3">
      <UButton type="submit" label="Save changes" icon="i-tabler-device-floppy" :loading="save.isPending.value" :disabled="ops.length === 0 || !!conflict" />
      <UButton label="Discard changes" color="neutral" variant="outline" :disabled="ops.length === 0" @click="discard" />
      <span v-if="ops.length === 0" class="text-sm text-muted">No changes yet.</span>
    </div>
    <UAlert
      v-if="outcome?.status === 'rejected'"
      color="error"
      variant="subtle"
      icon="i-tabler-shield"
      :title="`Not saved: ${outcome.message}`"
      :description="`Remove the secret from the text, then save again. Rules: ${outcome.rules.join(', ')}`"
      role="alert"
    />
    <UAlert
      v-else-if="outcome?.status === 'tombstoned'"
      color="error"
      variant="subtle"
      icon="i-tabler-trash-x"
      :title="`Not saved: you deleted this content on ${outcome.deleted_at} (reason: ${outcome.reason}).`"
      description="A deleted note's content cannot come back. Change the text, then save again."
      role="alert"
    />
    <QueryError v-if="save.error.value" :error="save.error.value" @retry="submit" />
  </UForm>
</template>
