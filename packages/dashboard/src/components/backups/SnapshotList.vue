<script setup lang="ts">
import type { SnapshotRetention } from '../../api/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useApi } from '../../api/client'
import { keys } from '../../api/queries'
import { retentionDays } from '../../api/types'
import { formatBackupTime, formatBytes, formatDateTime } from '../../lib/format'
import QueryError from '../QueryError.vue'

const api = useApi()
const toast = useToast()
const queryClient = useQueryClient()

const backups = useQuery({ queryKey: keys.backups, queryFn: () => api.backups() })
const backupTime = computed(() => backups.data.value ? formatBackupTime(backups.data.value.settings) : 'the backup time')
const snapshots = useQuery({ queryKey: keys.snapshots, queryFn: () => api.snapshots().then(response => response.snapshots) })

const FOREVER = 'forever'
type RetentionKey = `${NonNullable<SnapshotRetention>}` | typeof FOREVER

function retentionLabel(days: SnapshotRetention): string {
  if (days === null)
    return 'Forever'
  return days === 365
    ? '1 year'
    : `${days} days`
}

const retentionItems = [
  ...retentionDays.map(days => ({ value: `${days}` as RetentionKey, label: retentionLabel(days) })),
  { value: FOREVER as RetentionKey, label: retentionLabel(null) },
]

const saveRetention = useMutation({
  mutationFn: (days: SnapshotRetention) => api.updateBackups({ snapshot_retention_days: days }),
  onSuccess: (data) => {
    queryClient.setQueryData(keys.backups, data)
    const days = data.settings.snapshot_retention_days
    toast.add({
      title: days === null
        ? 'Kioku now keeps every snapshot.'
        : `Kioku now keeps snapshots for ${retentionLabel(days)}.`,
      color: 'success',
      icon: 'i-tabler-check',
    })
  },
})

const retention = computed<RetentionKey | undefined>({
  get: () => {
    const days = backups.data.value?.settings.snapshot_retention_days
    if (days === undefined)
      return undefined
    return days === null
      ? FOREVER
      : `${days}` as RetentionKey
  },
  set: (key: RetentionKey | undefined) => {
    if (key !== undefined)
      saveRetention.mutate(key === FOREVER ? null : Number(key) as NonNullable<SnapshotRetention>)
  },
})

const take = useMutation({
  mutationFn: () => api.takeSnapshot(),
  onSuccess: async ({ snapshot }) => {
    toast.add({ title: `Saved the snapshot ${snapshot.name}.`, color: 'success', icon: 'i-tabler-check' })
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: keys.snapshots }),
      queryClient.invalidateQueries({ queryKey: keys.health }),
    ])
  },
})

const kindLabel = { nightly: 'Nightly', manual: 'Taken by hand' } as const
</script>

<template>
  <UPageCard title="Snapshots" variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'items-stretch', title: 'px-4 pt-4 sm:px-6 sm:pt-6' }">
    <div class="grid gap-4 border-b border-default px-4 pb-4 sm:px-6 sm:pb-6">
      <p class="text-sm text-muted">
        A snapshot is one zip with every note and every version, the audit log and the collections. Kioku saves one every night at {{ backupTime }}. It restores nothing from it by itself; download one to keep a copy or to look into it.
      </p>
      <div class="flex flex-wrap items-start justify-between gap-4">
        <UFormField label="Keep snapshots for" name="retention" :help="retention === FOREVER ? 'Snapshots stay in R2 until you delete them there.' : `The nightly job at ${backupTime} deletes older snapshots.`">
          <USelect
            v-model="retention"
            :items="retentionItems"
            :loading="backups.isPending.value || saveRetention.isPending.value"
            :disabled="!backups.data.value || saveRetention.isPending.value"
            class="w-40"
            aria-label="Keep snapshots for"
          />
        </UFormField>
        <UButton
          label="Take a snapshot now"
          icon="i-tabler-camera"
          color="neutral"
          variant="outline"
          class="sm:mt-6"
          :loading="take.isPending.value"
          @click="take.mutate()"
        />
      </div>
      <QueryError v-if="backups.error.value" :error="backups.error.value" @retry="backups.refetch()" />
      <QueryError v-if="saveRetention.error.value" :error="saveRetention.error.value" />
      <QueryError v-if="take.error.value" :error="take.error.value" />
    </div>

    <QueryError v-if="snapshots.error.value" :error="snapshots.error.value" class="m-4 sm:mx-6" @retry="snapshots.refetch()" />
    <div v-else-if="snapshots.isPending.value" class="grid gap-2 p-4 sm:px-6" role="status" aria-label="Loading snapshots">
      <USkeleton v-for="index in 3" :key="index" class="h-12 w-full" />
    </div>
    <UEmpty
      v-else-if="snapshots.data.value?.length === 0"
      icon="i-tabler-file-zip"
      title="No snapshots yet."
:description="`The first nightly snapshot comes at ${backupTime}, or take one now.`"
      variant="naked"
      class="py-8"
    />
    <ul v-else-if="snapshots.data.value" class="divide-y divide-default" aria-label="Snapshots">
      <li v-for="snapshot in snapshots.data.value" :key="snapshot.key" class="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div class="min-w-0 text-sm">
          <p class="flex flex-wrap items-center gap-2 font-medium text-highlighted">
            <time :datetime="snapshot.created_at" class="tabular">{{ formatDateTime(snapshot.created_at) }}</time>
            <UBadge :label="kindLabel[snapshot.kind]" :color="snapshot.kind === 'nightly' ? 'neutral' : 'primary'" variant="subtle" size="sm" />
          </p>
          <p class="text-muted tabular">
            {{ snapshot.name }}, {{ formatBytes(snapshot.size) }}
          </p>
        </div>
        <UButton
          :to="api.snapshotUrl(snapshot.name)"
          external
          download
          label="Download"
          icon="i-tabler-download"
          color="neutral"
          variant="ghost"
          :aria-label="`Download the snapshot ${snapshot.name}`"
        />
      </li>
    </ul>
  </UPageCard>
</template>
