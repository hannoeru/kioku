<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { Note, RestoreNoteResponse, VersionSummary } from '../../api/types'
import { useMutation, useQuery } from '@tanstack/vue-query'
import { computed, shallowRef, watch } from 'vue'
import { useApi } from '../../api/client'
import { keys, useNoteChanged } from '../../api/queries'
import ConfirmModal from '../../components/ConfirmModal.vue'
import DiffView from '../../components/history/DiffView.vue'
import VersionChanges from '../../components/history/VersionChanges.vue'
import QueryError from '../../components/QueryError.vue'
import { formatDateTime } from '../../lib/format'

const props = defineProps<{ note: Note }>()

const api = useApi()
const toast = useToast()
const noteChanged = useNoteChanged()

const versions = useQuery(() => ({
  queryKey: [...keys.note(props.note.id), 'versions'],
  queryFn: () => api.versions(props.note.id).then(response => response.versions),
}))

const from = shallowRef<number>()
const to = shallowRef<number>()
watch(() => versions.data.value, (list) => {
  if (!list?.length)
    return
  to.value = list[0]!.version
  from.value = list[1]?.version ?? list[0]!.version
}, { immediate: true })

function useVersion(version: () => number | undefined) {
  return useQuery(() => ({
    queryKey: [...keys.note(props.note.id), 'version', version()],
    queryFn: () => api.version(props.note.id, version()!).then(response => response.version),
    enabled: version() !== undefined,
    staleTime: Infinity,
  }))
}
const before = useVersion(() => from.value)
const after = useVersion(() => to.value)

const confirmOpen = shallowRef(false)
const restoring = shallowRef<VersionSummary>()
const outcome = shallowRef<RestoreNoteResponse>()

const restore = useMutation({
  mutationFn: (version: number) => api.restoreNote(props.note.id, { version, if_version: props.note.version }),
  onSuccess: async (result) => {
    outcome.value = result
    if (result.status === 'updated')
      toast.add({ title: `Restored. The note is now version ${result.version}.`, color: 'success', icon: 'i-tabler-check' })
    else if (result.status === 'unchanged')
      toast.add({ title: 'That version already matches the note. Nothing changed.', icon: 'i-tabler-info-square-rounded' })
    if (result.status !== 'rejected' && result.status !== 'tombstoned')
      await noteChanged(props.note.id)
  },
})

function askRestore(version: VersionSummary) {
  restoring.value = version
  outcome.value = undefined
  confirmOpen.value = true
}

const columns: TableColumn<VersionSummary>[] = [
  { accessorKey: 'version', header: 'Version' },
  { id: 'from', header: 'From' },
  { id: 'to', header: 'To' },
  { id: 'change', header: 'Change' },
  { id: 'actions', header: () => '' },
]

const compared = computed(() => before.data.value && after.data.value ? { before: before.data.value, after: after.data.value } : undefined)
</script>

<template>
  <div class="grid gap-6">
    <QueryError v-if="versions.error.value" :error="versions.error.value" @retry="versions.refetch()" />
    <template v-else>
      <UAlert
        v-if="outcome?.status === 'conflict'"
        color="error"
        variant="subtle"
        icon="i-tabler-git-branch"
        :title="`The note changed before the restore (it is now version ${outcome.current.version}).`"
        description="Check the list again, then restore."
        role="alert"
      />
      <UAlert
        v-else-if="outcome?.status === 'rejected'"
        color="error"
        variant="subtle"
        icon="i-tabler-shield"
        :title="`Not restored: ${outcome.message}`"
        role="alert"
      />
      <UAlert
        v-else-if="outcome?.status === 'tombstoned'"
        color="error"
        variant="subtle"
        icon="i-tabler-trash-x"
        :title="`Not restored: you deleted this content on ${outcome.deleted_at} (reason: ${outcome.reason}).`"
        description="A deleted note's content cannot come back."
        role="alert"
      />
      <QueryError v-if="restore.error.value" :error="restore.error.value" />

      <UTable
        :data="versions.data.value ?? []"
        :columns="columns"
        :loading="versions.isPending.value"
        caption="Versions of this note, newest first. Choose two to compare."
        :ui="{ caption: 'sr-only', td: 'align-top whitespace-normal px-3', th: 'text-xs px-3' }"
      >
        <template #version-cell="{ row }">
          <span class="flex flex-wrap items-center gap-2">
            <span class="font-medium text-highlighted tabular">{{ row.original.version }}</span>
            <UBadge v-if="row.original.version === props.note.version" label="current" color="primary" variant="subtle" size="sm" />
          </span>
        </template>
        <template #from-cell="{ row }">
          <input v-model="from" type="radio" name="from" class="size-4 accent-(--ui-primary)" :value="row.original.version" :aria-label="`Compare from version ${row.original.version}`">
        </template>
        <template #to-cell="{ row }">
          <input v-model="to" type="radio" name="to" class="size-4 accent-(--ui-primary)" :value="row.original.version" :aria-label="`Compare to version ${row.original.version}`">
        </template>
        <template #change-cell="{ row }">
          <p class="text-highlighted whitespace-normal">
            {{ row.original.summary }}
          </p>
          <p class="text-xs text-muted">
            <time :datetime="row.original.created_at">{{ formatDateTime(row.original.created_at) }}</time>,
            {{ row.original.actor_name ?? row.original.actor }}
          </p>
        </template>
        <template #actions-cell="{ row }">
          <div class="text-end">
            <UButton
              v-if="row.original.version !== props.note.version && !props.note.read_only"
              label="Restore"
              icon="i-tabler-arrow-back-up"
              color="neutral"
              variant="outline"
              size="sm"
              :disabled="restore.isPending.value"
              @click="askRestore(row.original)"
            />
          </div>
        </template>
      </UTable>

      <section v-if="from !== undefined && to !== undefined" class="grid gap-3" aria-labelledby="compare-title">
        <h2 id="compare-title" class="text-lg font-semibold text-highlighted">
          Version {{ from }} compared with version {{ to }}
        </h2>
        <QueryError v-if="before.error.value || after.error.value" :error="before.error.value ?? after.error.value" />
        <template v-else-if="compared">
          <VersionChanges :before="compared.before" :after="compared.after" />
          <DiffView :before="compared.before.body" :after="compared.after.body" :before-label="`Version ${from}`" :after-label="`Version ${to}`" />
        </template>
        <USkeleton v-else class="h-32 w-full" role="status" aria-label="Loading both versions" />
      </section>
    </template>

    <ConfirmModal
      v-model:open="confirmOpen"
      :title="`Restore version ${restoring?.version}?`"
      confirm-label="Restore"
      @confirm="restoring && restore.mutate(restoring.version)"
    >
      <p>
        Kioku makes a new version with the title, type, tags, path, topic key and text of version {{ restoring?.version }}.
        The current version {{ props.note.version }} stays in the history.
      </p>
    </ConfirmModal>
  </div>
</template>
