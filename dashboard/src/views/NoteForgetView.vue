<script setup lang="ts">
import type { ForgetNoteBody, Note } from '../api/types'
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import { computed, shallowRef, useId } from 'vue'
import { useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys, useNoteChanged } from '../api/queries'
import QueryError from '../components/QueryError.vue'

const props = defineProps<{ note: Note, vault: string }>()

const CONFIRM_WORD = 'delete'

const api = useApi()
const router = useRouter()
const queryClient = useQueryClient()
const noteChanged = useNoteChanged()
const id = useId()

const archiveReason = shallowRef('')
const deleteReason = shallowRef('')
const typed = shallowRef('')
const archived = shallowRef<'archived' | 'unchanged'>()

const canDelete = computed(() => typed.value.trim().toLowerCase() === CONFIRM_WORD && deleteReason.value.trim().length > 0)

const forget = useMutation({
  mutationFn: (body: ForgetNoteBody) => api.forgetNote(props.vault, props.note.id, body),
  onSuccess: async (result, body) => {
    const outcome = result.results[0]?.result
    if (body.mode === 'archive') {
      archived.value = outcome === 'archived' ? 'archived' : 'unchanged'
      await noteChanged(props.vault, props.note.id)
      return
    }
    await router.replace({
      name: 'deleted',
      params: { vault: props.vault },
      state: { title: props.note.title, ...result.residual_copies },
    })
    queryClient.removeQueries({ queryKey: keys.note(props.vault, props.note.id) })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.notes(props.vault) }),
      queryClient.invalidateQueries({ queryKey: keys.search(props.vault) }),
      queryClient.invalidateQueries({ queryKey: keys.audit(props.vault) }),
    ])
  },
})
</script>

<template>
  <div class="forget">
    <QueryError v-if="forget.error.value" :error="forget.error.value" />

    <form class="panel p-5" :aria-labelledby="`${id}-archive`" @submit.prevent="forget.mutate({ mode: 'archive', reason: archiveReason.trim() })">
      <h2 :id="`${id}-archive`" class="m-0 text-lg">
        Archive
      </h2>
      <p>
        An archived note stays in the vault with all its versions. Search and agent context leave it out unless they ask for archived notes.
      </p>
      <label class="field-label" :for="`${id}-archive-reason`">Reason</label>
      <input :id="`${id}-archive-reason`" v-model="archiveReason" class="field" type="text" required maxlength="500" :disabled="props.note.status === 'archived'">
      <div class="actions">
        <button type="submit" class="btn" :disabled="forget.isPending.value || !archiveReason.trim() || props.note.status === 'archived'">
          Archive this note
        </button>
        <span v-if="props.note.status === 'archived' && !archived" class="hint">This note is archived.</span>
        <span v-if="archived" role="status">{{ archived === 'archived' ? 'Archived.' : 'This note was already archived.' }}</span>
      </div>
    </form>

    <form class="panel danger p-5" :aria-labelledby="`${id}-delete`" @submit.prevent="canDelete && forget.mutate({ mode: 'delete', reason: deleteReason.trim() })">
      <h2 :id="`${id}-delete`" class="m-0 text-lg">
        Delete for good
      </h2>
      <p>
        Kioku removes the note, its versions, its search index entries and its Markdown copy. A tombstone stops an import from bringing it back.
        Backup copies stay for up to 30 days: Durable Object recovery and the nightly R2 snapshots. The next page shows the exact dates.
      </p>
      <label class="field-label" :for="`${id}-delete-reason`">Reason</label>
      <input :id="`${id}-delete-reason`" v-model="deleteReason" class="field" type="text" required maxlength="500">
      <label class="field-label mt-4" :for="`${id}-confirm`">Type <strong>{{ CONFIRM_WORD }}</strong> to confirm</label>
      <input :id="`${id}-confirm`" v-model="typed" class="field max-w-16rem" type="text" autocomplete="off" spellcheck="false" autocapitalize="off">
      <div class="actions">
        <button type="submit" class="btn-danger" :disabled="forget.isPending.value || !canDelete">
          Delete this note
        </button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.forget {
  display: grid;
  gap: 1.5rem;
  max-width: 44rem;
}

.danger {
  border-color: var(--shu);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.75rem;
  margin-block-start: 1rem;
}
</style>
