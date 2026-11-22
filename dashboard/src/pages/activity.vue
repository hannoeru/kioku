<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { AuditEntry } from '../api/types'
import { useInfiniteQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { formatDateTime } from '../lib/format'
import { queryText } from '../lib/route-query'

const api = useApi()
const route = useRoute()
const vault = useVault()
const noteId = computed(() => queryText(route.query.note_id))

const audit = useInfiniteQuery(() => ({
  queryKey: [...keys.audit(vault.value), noteId.value],
  queryFn: ({ pageParam }) => api.audit(vault.value, { note_id: noteId.value, cursor: pageParam, limit: 50 }),
  initialPageParam: undefined as string | undefined,
  getNextPageParam: last => last.next_cursor ?? undefined,
}))

const items = computed(() => audit.data.value?.pages.flatMap(page => page.items) ?? [])

const columns: TableColumn<AuditEntry>[] = [
  { accessorKey: 'at', header: 'When' },
  { accessorKey: 'op', header: 'Action' },
  { accessorKey: 'note_id', header: 'Note' },
  { id: 'by', header: 'By' },
  { accessorKey: 'summary', header: 'Summary' },
]

function opColor(op: string) {
  if (op.includes('delete'))
    return 'error' as const
  if (op.includes('archive'))
    return 'warning' as const
  return 'neutral' as const
}
</script>

<template>
  <UDashboardPanel id="activity">
    <template #header>
      <UDashboardNavbar title="Activity">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <p class="max-w-2xl text-sm text-muted">
        The audit log: every write, edit and forget, newest first. It keeps who made the change, never the deleted text.
      </p>
      <UAlert
        v-if="noteId"
        color="neutral"
        variant="subtle"
        icon="i-pixelarticons-filter"
        title="Showing one note only."
        :actions="[{ label: 'Show all notes', color: 'neutral', variant: 'outline', to: { name: 'activity', params: { vault } } }]"
        orientation="horizontal"
      />

      <QueryError v-if="audit.error.value" :error="audit.error.value" @retry="audit.refetch()" />
      <template v-else>
        <UTable
          :data="items"
          :columns="columns"
          :loading="audit.isPending.value"
          caption="Audit log entries"
          class="shrink-0"
          :ui="{
            caption: 'sr-only',
            base: 'table-fixed border-separate border-spacing-0 min-w-[48rem]',
            thead: '[&>tr]:bg-elevated/50 [&>tr]:after:content-none',
            tbody: '[&>tr]:last:[&>td]:border-b-0',
            th: 'py-2 first:rounded-l-lg last:rounded-r-lg border-y border-default first:border-l last:border-r',
            td: 'border-b border-default align-top whitespace-normal',
            separator: 'h-0',
          }"
        >
          <template #at-cell="{ row }">
            <time class="whitespace-nowrap tabular" :datetime="row.original.at">{{ formatDateTime(row.original.at) }}</time>
          </template>
          <template #op-cell="{ row }">
            <UBadge :label="row.original.op.replaceAll('_', ' ')" :color="opColor(row.original.op)" variant="subtle" class="whitespace-nowrap" />
          </template>
          <template #note_id-cell="{ row }">
            <ULink
              v-if="row.original.note_id"
              :to="{ name: 'note', params: { vault, id: row.original.note_id } }"
              :aria-label="`Open note ${row.original.note_id}`"
              class="text-primary underline underline-offset-4"
            >
              Open
            </ULink>
          </template>
          <template #by-cell="{ row }">
            <span class="text-highlighted">{{ row.original.actor_name ?? row.original.actor_client }}</span>
            <span v-if="row.original.token_id" class="block text-xs text-muted">access token</span>
          </template>
          <template #empty>
            <UEmpty icon="i-pixelarticons-checklist" title="Nothing is in the audit log yet." variant="naked" />
          </template>
        </UTable>
        <div v-if="items.length" class="flex flex-wrap items-center gap-3">
          <UButton
            v-if="audit.hasNextPage.value"
            label="Show older entries"
            color="neutral"
            variant="outline"
            :loading="audit.isFetchingNextPage.value"
            @click="audit.fetchNextPage()"
          />
          <p class="text-sm text-muted" role="status">
            Showing {{ items.length }} entries
          </p>
        </div>
      </template>
    </template>
  </UDashboardPanel>
</template>
