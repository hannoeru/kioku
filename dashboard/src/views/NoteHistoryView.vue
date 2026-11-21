<script setup lang="ts">
import type { Note, RestoreNoteResponse, VersionSummary } from '../api/types'
import { useMutation, useQuery } from '@tanstack/vue-query'
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useApi } from '../api/client'
import { keys, useNoteChanged } from '../api/queries'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import DiffView from '../components/DiffView.vue'
import QueryError from '../components/QueryError.vue'
import VersionChanges from '../components/VersionChanges.vue'
import { formatDateTime } from '../lib/format'

const props = defineProps<{ note: Note, vault: string }>()

const api = useApi()
const noteChanged = useNoteChanged()
const confirm = useTemplateRef<InstanceType<typeof ConfirmDialog>>('confirm')

const versions = useQuery(() => ({
  queryKey: [...keys.note(props.vault, props.note.id), 'versions'],
  queryFn: () => api.versions(props.vault, props.note.id).then(response => response.versions),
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
    queryKey: [...keys.note(props.vault, props.note.id), 'version', version()],
    queryFn: () => api.version(props.vault, props.note.id, version()!).then(response => response.version),
    enabled: version() !== undefined,
    staleTime: Infinity,
  }))
}
const before = useVersion(() => from.value)
const after = useVersion(() => to.value)

const restoring = shallowRef<VersionSummary>()
const outcome = shallowRef<RestoreNoteResponse>()

const restore = useMutation({
  mutationFn: (version: number) => api.restoreNote(props.vault, props.note.id, { version, if_version: props.note.version }),
  onSuccess: async (result) => {
    outcome.value = result
    if (result.status === 'updated' || result.status === 'unchanged' || result.status === 'conflict')
      await noteChanged(props.vault, props.note.id)
  },
})

function askRestore(version: VersionSummary) {
  restoring.value = version
  outcome.value = undefined
  confirm.value?.open()
}

const compared = computed(() => before.data.value && after.data.value ? { before: before.data.value, after: after.data.value } : undefined)
</script>

<template>
  <div class="history">
    <QueryError v-if="versions.error.value" :error="versions.error.value" @retry="versions.refetch()" />
    <p v-else-if="versions.isPending.value" class="hint" role="status">
      Loading versions…
    </p>
    <template v-else-if="versions.data.value">
      <div aria-live="polite">
        <p v-if="outcome?.status === 'updated'" class="panel p-3" role="status">
          Restored. The note is now version {{ outcome.version }}.
        </p>
        <p v-else-if="outcome?.status === 'unchanged'" class="panel p-3" role="status">
          That version already matches the note. Nothing changed.
        </p>
        <p v-else-if="outcome?.status === 'conflict'" class="panel border-shu bg-shusoft p-3" role="alert">
          The note changed before the restore (it is now version {{ outcome.current.version }}). Check the list again, then restore.
        </p>
        <p v-else-if="outcome?.status === 'rejected'" class="panel border-shu bg-shusoft p-3" role="alert">
          Not restored: {{ outcome.message }}
        </p>
      </div>
      <QueryError v-if="restore.error.value" :error="restore.error.value" />

      <table class="versions">
        <caption class="visually-hidden">
          Versions of this note, newest first. Choose two to compare.
        </caption>
        <thead>
          <tr>
            <th scope="col">
              Version
            </th>
            <th scope="col">
              Compare from
            </th>
            <th scope="col">
              Compare to
            </th>
            <th scope="col">
              Change
            </th>
            <th scope="col">
              <span class="visually-hidden">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="version in versions.data.value" :key="version.version">
            <th scope="row" class="tabular">
              {{ version.version }}
              <span v-if="version.version === props.note.version" class="hint">(current)</span>
            </th>
            <td>
              <input v-model="from" type="radio" name="from" :value="version.version" :aria-label="`Compare from version ${version.version}`">
            </td>
            <td>
              <input v-model="to" type="radio" name="to" :value="version.version" :aria-label="`Compare to version ${version.version}`">
            </td>
            <td>
              <p class="m-0">
                {{ version.summary }}
              </p>
              <p class="hint m-0">
                <time :datetime="version.created_at">{{ formatDateTime(version.created_at) }}</time>,
                {{ version.actor_name ?? version.actor }}
              </p>
            </td>
            <td class="text-end">
              <button
                v-if="version.version !== props.note.version"
                type="button"
                class="btn"
                :disabled="restore.isPending.value"
                @click="askRestore(version)"
              >
                Restore
              </button>
            </td>
          </tr>
        </tbody>
      </table>

      <section v-if="from !== undefined && to !== undefined" class="mt-8" aria-labelledby="compare-title">
        <h2 id="compare-title" class="text-lg mb-3">
          Version {{ from }} compared with version {{ to }}
        </h2>
        <QueryError v-if="before.error.value || after.error.value" :error="before.error.value ?? after.error.value" />
        <template v-else-if="compared">
          <VersionChanges :before="compared.before" :after="compared.after" />
          <DiffView :before="compared.before.body" :after="compared.after.body" :before-label="`Version ${from}`" :after-label="`Version ${to}`" />
        </template>
        <p v-else class="hint" role="status">
          Loading both versions…
        </p>
      </section>
    </template>

    <ConfirmDialog ref="confirm" :title="`Restore version ${restoring?.version}?`" confirm-label="Restore" @confirm="restoring && restore.mutate(restoring.version)">
      <p class="m-0">
        Kioku makes a new version with the title, type, tags, path, topic key and text of version {{ restoring?.version }}.
        The current version {{ props.note.version }} stays in the history.
      </p>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.versions {
  width: 100%;
  border-collapse: collapse;
}

.versions :is(th, td) {
  padding: 0.6rem 0.75rem;
  border-block-end: 1px solid var(--rule);
  text-align: start;
  vertical-align: top;
}

.versions thead th {
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--muted);
}

.versions .text-end {
  text-align: end;
}
</style>
