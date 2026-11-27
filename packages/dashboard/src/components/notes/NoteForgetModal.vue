<script setup lang="ts">
import type { ForgetNoteBody, ForgetNoteResponse, Note } from '../../api/types'
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, shallowRef } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as z from 'zod'
import { useApi } from '../../api/client'
import { keys, useNoteChanged } from '../../api/queries'
import { useReturnFocus } from '../../composables/useReturnFocus'
import { formatDate } from '../../lib/format'
import QueryError from '../QueryError.vue'

const props = defineProps<{ note: Note }>()

const open = defineModel<boolean>('open', { required: true })
const { content } = useReturnFocus(open)

const CONFIRM_WORD = 'delete'

const api = useApi()
const route = useRoute()
const router = useRouter()
const toast = useToast()
const queryClient = useQueryClient()
const noteChanged = useNoteChanged()

const reason = z.string().trim().min(1, 'Give a reason.').max(500)
const archiveSchema = z.object({ reason })
const deleteSchema = z.object({
  reason,
  confirm: z.string().refine(value => value.trim().toLowerCase() === CONFIRM_WORD, `Type ${CONFIRM_WORD} to confirm.`),
})

const archive = reactive({ reason: '' })
const remove = reactive({ reason: '', confirm: '' })
const deleted = shallowRef<ForgetNoteResponse['residual_copies']>()

const canDelete = computed(() => deleteSchema.safeParse(remove).success)
const archived = computed(() => props.note.status === 'archived')

const forget = useMutation({
  mutationFn: (body: ForgetNoteBody) => api.forgetNote(props.note.id, body),
  onSuccess: async (result, body) => {
    if (body.mode === 'archive') {
      const outcome = result.results[0]?.result
      toast.add({ title: outcome === 'archived' ? 'Archived.' : 'This note was already archived.', color: 'success', icon: 'i-tabler-archive' })
      open.value = false
      await noteChanged(props.note.id)
      return
    }
    deleted.value = result.residual_copies
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.notes }),
      queryClient.invalidateQueries({ queryKey: keys.search }),
      queryClient.invalidateQueries({ queryKey: keys.audit }),
    ])
  },
})

async function onOpenChange(value: boolean) {
  open.value = value
  if (value || !deleted.value)
    return
  await router.replace({ name: 'notes', query: route.query })
  queryClient.removeQueries({ queryKey: keys.note(props.note.id) })
}
</script>

<template>
  <UModal
    :open="open"
    :title="deleted ? 'Note deleted' : 'Archive or delete'"
    :description="deleted ? `Kioku deleted “${props.note.title}”.` : props.note.title"
    :dismissible="!forget.isPending.value"
    :content="content"
    @update:open="onOpenChange"
  >
    <template #body>
      <div v-if="deleted" class="grid gap-4">
        <p>Copies of it can still exist in backups until these dates. After them, the note is gone everywhere.</p>
        <dl class="grid gap-3 rounded-lg border border-default p-4">
          <div>
            <dt class="text-sm text-muted">
              Durable Object point-in-time recovery
            </dt>
            <dd class="font-medium text-highlighted tabular">
              <time :datetime="deleted.do_point_in_time_recovery_until">{{ formatDate(deleted.do_point_in_time_recovery_until) }}</time>
            </dd>
          </div>
          <div>
            <dt class="text-sm text-muted">
              R2 snapshots
            </dt>
            <dd class="font-medium text-highlighted tabular">
              <time v-if="deleted.r2_snapshots_until" :datetime="deleted.r2_snapshots_until">{{ formatDate(deleted.r2_snapshots_until) }}</time>
              <template v-else>
                Until you delete them: you keep snapshots forever
              </template>
            </dd>
          </div>
          <div v-if="deleted.github_backup_repository">
            <dt class="text-sm text-muted">
              Git history of the GitHub backup
            </dt>
            <dd class="font-medium text-highlighted">
              In {{ deleted.github_backup_repository }} until you rewrite its history
            </dd>
          </div>
        </dl>
      </div>

      <div v-else class="grid gap-6">
        <QueryError v-if="forget.error.value" :error="forget.error.value" />

        <UForm
          :schema="archiveSchema"
          :state="archive"
          class="grid gap-3"
          aria-labelledby="forget-archive"
          @submit="forget.mutate({ mode: 'archive', reason: archive.reason.trim() })"
        >
          <h3 id="forget-archive" class="font-semibold text-highlighted">
            Archive
          </h3>
          <p class="text-sm text-muted">
            An archived note stays in the vault with all its versions. Search and agent context leave it out unless they ask for archived notes.
          </p>
          <UFormField label="Reason" name="reason" required>
            <UInput v-model="archive.reason" maxlength="500" :disabled="archived" class="w-full" data-field="archive-reason" />
          </UFormField>
          <div class="flex flex-wrap items-center gap-3">
            <UButton type="submit" label="Archive this note" icon="i-tabler-archive" color="neutral" variant="outline" :loading="forget.isPending.value && forget.variables.value?.mode === 'archive'" :disabled="archived || !archive.reason.trim()" />
            <span v-if="archived" class="text-sm text-muted">This note is archived.</span>
          </div>
        </UForm>

        <USeparator />

        <UForm
          :schema="deleteSchema"
          :state="remove"
          class="grid gap-3"
          aria-labelledby="forget-delete"
          @submit="forget.mutate({ mode: 'delete', reason: remove.reason.trim() })"
        >
          <h3 id="forget-delete" class="font-semibold text-error">
            Delete for good
          </h3>
          <p class="text-sm text-muted">
            Kioku removes the note, its versions, its search index entries and its Markdown copy. A tombstone stops an import from bringing it back.
            Backup copies stay for a time: Durable Object recovery for 30 days, the R2 snapshots for the snapshot retention, and the Git history of a GitHub backup until you rewrite it. After the delete, this window shows the dates.
          </p>
          <UFormField label="Reason" name="reason" required>
            <UInput v-model="remove.reason" maxlength="500" class="w-full" data-field="delete-reason" />
          </UFormField>
          <UFormField name="confirm" required>
            <template #label>
              Type <strong>{{ CONFIRM_WORD }}</strong> to confirm
            </template>
            <UInput v-model="remove.confirm" autocomplete="off" spellcheck="false" autocapitalize="off" class="w-full max-w-64" data-field="delete-confirm" />
          </UFormField>
          <div>
            <UButton type="submit" label="Delete this note" icon="i-tabler-trash" color="error" :loading="forget.isPending.value && forget.variables.value?.mode === 'delete'" :disabled="!canDelete" />
          </div>
        </UForm>
      </div>
    </template>
    <template v-if="deleted" #footer>
      <div class="flex w-full justify-end">
        <UButton label="Back to notes" @click="onOpenChange(false)" />
      </div>
    </template>
  </UModal>
</template>
