<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, watch } from 'vue'
import { useApi } from '../../api/client'
import { keys } from '../../api/queries'
import { formatBackupTime, formatInZone } from '../../lib/format'
import QueryError from '../QueryError.vue'

const api = useApi()
const toast = useToast()
const queryClient = useQueryClient()

const backups = useQuery({ queryKey: keys.backups, queryFn: () => api.backups() })
const settings = computed(() => backups.data.value?.settings)

const timeItems = Array.from({ length: 96 }, (_, quarter) => {
  const hours = String(Math.floor(quarter / 4)).padStart(2, '0')
  const minutes = String((quarter % 4) * 15).padStart(2, '0')
  return `${hours}:${minutes}`
})

const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
const draft = reactive({ backup_time: '03:00', time_zone: browserZone })

watch(settings, (value) => {
  if (value) {
    draft.backup_time = value.backup_time
    draft.time_zone = value.time_zone
  }
}, { immediate: true })

const zoneItems = computed(() => [
  ...new Set([
    ...Intl.supportedValuesOf('timeZone'),
    browserZone,
    ...(settings.value ? [settings.value.time_zone] : []),
  ]),
].sort().map(zone => ({
  value: zone,
  label: zone === browserZone ? `${zone} (this browser)` : zone,
})))

const changed = computed(() => settings.value !== undefined
  && (draft.backup_time !== settings.value.backup_time || draft.time_zone !== settings.value.time_zone))

const save = useMutation({
  mutationFn: () => api.updateBackups({ backup_time: draft.backup_time, time_zone: draft.time_zone }),
  onSuccess: (data) => {
    queryClient.setQueryData(keys.backups, data)
    toast.add({
      title: `The backups now run every night at ${formatBackupTime(data.settings)}.`,
      color: 'success',
      icon: 'i-tabler-check',
    })
  },
})

const nextRun = computed(() => {
  const data = backups.data.value
  return data && { iso: data.nightly.next_run_at, text: formatInZone(data.nightly.next_run_at, data.settings.time_zone) }
})
</script>

<template>
  <UPageCard title="Backup time" variant="subtle">
    <p class="text-sm text-muted">
      The snapshot, the snapshot retention, the backup to GitHub and the reconcile run once a night at this time. Kioku looks every 15 minutes. When you choose a time that already passed today and tonight's backup did not run yet, it runs within 15 minutes.
    </p>

    <QueryError v-if="backups.error.value" :error="backups.error.value" @retry="backups.refetch()" />
    <div v-else-if="backups.isPending.value" class="grid gap-2" role="status" aria-label="Loading the backup time">
      <USkeleton class="h-10 w-full" />
    </div>

    <template v-else-if="settings">
      <UForm :state="draft" class="grid gap-4 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-start" aria-label="Backup time" @submit="save.mutate()">
        <UFormField label="Time" name="backup_time">
          <USelect v-model="draft.backup_time" :items="timeItems" class="w-full tabular" aria-label="Backup time" />
        </UFormField>
        <UFormField label="Time zone" name="time_zone">
          <USelectMenu
            v-model="draft.time_zone"
            :items="zoneItems"
            value-key="value"
            :search-input="{ placeholder: 'Search time zones' }"
            class="w-full"
            aria-label="Time zone"
          />
          <template v-if="draft.time_zone !== browserZone" #help>
            <UButton
              :label="`Use the zone of this browser, ${browserZone}`"
              color="neutral"
              variant="link"
              size="xs"
              class="p-0"
              @click="draft.time_zone = browserZone"
            />
          </template>
        </UFormField>
        <UButton type="submit" label="Save" :disabled="!changed" :loading="save.isPending.value" class="sm:mt-6" />
      </UForm>
      <QueryError v-if="save.error.value" :error="save.error.value" />

      <p v-if="nextRun" class="flex flex-wrap items-center gap-2 text-sm" aria-label="Next run">
        <UIcon name="i-tabler-clock" class="size-4 text-muted" />
        <span class="text-muted">Next run:</span>
        <time :datetime="nextRun.iso" class="font-medium text-highlighted tabular">{{ nextRun.text }}</time>
      </p>
    </template>
  </UPageCard>
</template>
