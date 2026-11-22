<script setup lang="ts">
import type { TableColumn } from '@nuxt/ui'
import type { SyncIssue } from '../../api/types'
import { useMutation, useQueryClient } from '@tanstack/vue-query'
import { computed, shallowRef } from 'vue'
import { useRouter } from 'vue-router'
import { useApi } from '../../api/client'
import { keys, useSession, useSyncStatus } from '../../api/queries'
import ConfirmModal from '../../components/ConfirmModal.vue'
import QueryError from '../../components/QueryError.vue'
import { useVault } from '../../composables/useVault'
import { formatDateTime, formatRelative } from '../../lib/format'
import { branchUrl, commitUrl, issueReasonColor, pendingLabel, repositoryUrl, shortSha, SYNC_GUIDE_URL } from '../../lib/sync'

const POLL_MS = 15_000

const api = useApi()
const toast = useToast()
const router = useRouter()
const queryClient = useQueryClient()
const session = useSession()
const vault = useVault()

const status = useSyncStatus(vault, { poll: POLL_MS })
const vaults = computed(() => session.data.value?.vaults ?? [])
const sync = computed(() => status.data.value?.enabled ? status.data.value : undefined)
const remote = computed(() => sync.value?.remote ?? undefined)
const confirmOpen = shallowRef(false)

const run = useMutation({
  mutationFn: (name: string) => api.runSync(name),
  onSuccess: (result, name) => {
    queryClient.setQueryData(keys.sync(name), result)
    toast.add({ title: 'Sync started.', description: 'Kioku reads the branch head, then commits its own changes.', color: 'success', icon: 'i-pixelarticons-check' })
  },
})

const clear = useMutation({
  mutationFn: (name: string) => api.clearSyncIssues(name),
  onSuccess: async (_result, name) => {
    toast.add({ title: 'Cleared the sync issues.', color: 'success', icon: 'i-pixelarticons-check' })
    await queryClient.invalidateQueries({ queryKey: keys.sync(name) })
  },
})

function selectVault(name: string) {
  void router.replace({ name: 'sync', query: { vault: name } })
}

const columns: TableColumn<SyncIssue>[] = [
  { accessorKey: 'path', header: 'File' },
  { accessorKey: 'reason', header: 'Reason' },
  { accessorKey: 'message', header: 'Message' },
  { accessorKey: 'commit', header: 'Commit' },
  { accessorKey: 'at', header: 'When' },
]
</script>

<template>
  <UPageCard
    title="Git sync"
    description="Git sync keeps the active notes of a vault as Markdown files in a private GitHub repository. Edit them in Obsidian or any editor and push: Kioku reads the push within a minute. Changes made in Kioku go back to the repository as commits."
    variant="naked"
    orientation="horizontal"
  >
    <USelect
      v-if="vaults.length > 1"
      :model-value="vault"
      :items="vaults"
      icon="i-pixelarticons-database"
      aria-label="Vault"
      class="w-48 lg:ms-auto"
      @update:model-value="selectVault"
    />
  </UPageCard>

  <QueryError v-if="status.error.value" :error="status.error.value" @retry="status.refetch()" />
  <div v-else-if="status.isPending.value" class="grid gap-2" role="status" aria-label="Loading the sync status">
    <USkeleton v-for="index in 3" :key="index" class="h-12 w-full" />
  </div>

  <UPageCard v-else-if="!sync" variant="subtle">
    <UEmpty
      icon="i-pixelarticons-git-branch"
      :title="`Git sync is off for the vault ${vault}.`"
      variant="naked"
      class="py-4"
      :actions="[{ label: 'Read the Git sync guide', icon: 'i-pixelarticons-external-link', color: 'neutral', variant: 'outline', to: SYNC_GUIDE_URL, target: '_blank' }]"
    >
      <template #description>
        To turn it on, run <code class="rounded bg-elevated px-1 font-mono text-highlighted">pnpm kioku sync init</code> in your Kioku checkout. It connects the GitHub App to a private repository and writes the first commit with your notes.
      </template>
    </UEmpty>
  </UPageCard>

  <template v-else>
    <UAlert
      v-if="sync.last_error"
      role="alert"
      color="error"
      variant="subtle"
      icon="i-pixelarticons-alert"
      title="The last sync run failed."
      :description="sync.last_error"
    />

    <UPageCard variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'items-stretch' }">
      <dl class="divide-y divide-default text-sm">
        <div v-if="remote" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-6">
          <dt class="text-muted">
            Repository
          </dt>
          <dd class="flex flex-wrap items-center gap-2">
            <ULink :to="repositoryUrl(remote)" target="_blank" class="font-medium text-primary underline underline-offset-4">
              {{ remote.owner }}/{{ remote.repo }}
            </ULink>
            <ULink :to="branchUrl(remote)" target="_blank" class="rounded-md" :aria-label="`Branch ${remote.branch} on GitHub`">
              <UBadge :label="remote.branch" icon="i-pixelarticons-git-branch" color="neutral" variant="outline" />
            </ULink>
          </dd>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-6">
          <dt class="text-muted">
            Synced commit
          </dt>
          <dd>
            <ULink
              v-if="remote && sync.synced_commit"
              :to="commitUrl(remote, sync.synced_commit)"
              target="_blank"
              class="font-mono text-primary underline underline-offset-4"
              :aria-label="`Commit ${sync.synced_commit} on GitHub`"
            >
              {{ shortSha(sync.synced_commit) }}
            </ULink>
            <span v-else class="text-muted">None yet</span>
          </dd>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-6">
          <dt class="text-muted">
            Last run
          </dt>
          <dd>
            <time v-if="sync.last_run_at" :datetime="sync.last_run_at" :title="formatDateTime(sync.last_run_at)" class="text-highlighted">{{ formatRelative(sync.last_run_at) }}</time>
            <span v-else class="text-muted">Never</span>
          </dd>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-3 sm:px-6">
          <dt class="text-muted">
            Waiting in Kioku
          </dt>
          <dd class="text-highlighted">
            {{ sync.pending_outbound === 0 ? 'Nothing. Git has every change.' : pendingLabel(sync.pending_outbound) }}
          </dd>
        </div>
      </dl>
      <div class="flex flex-wrap items-center gap-3 border-t border-default px-4 py-3 sm:px-6">
        <UButton
          label="Sync now"
          icon="i-pixelarticons-reload"
          :loading="run.isPending.value"
          @click="run.mutate(vault)"
        />
        <p class="text-muted text-sm">
          Reads the branch head, then commits the waiting changes. Kioku also syncs on each push.
        </p>
      </div>
      <div v-if="run.error.value" class="px-4 pb-3 sm:px-6">
        <QueryError :error="run.error.value" />
      </div>
    </UPageCard>

    <UPageCard
      title="Issues"
      description="Files from Git that Kioku did not apply, and why. Fix the file and push again, then clear the list."
      variant="naked"
      orientation="horizontal"
    >
      <UButton
        label="Clear issues"
        icon="i-pixelarticons-trash"
        color="neutral"
        variant="outline"
        class="w-fit lg:ms-auto"
        :disabled="sync.issues.length === 0"
        :loading="clear.isPending.value"
        @click="confirmOpen = true"
      />
    </UPageCard>
    <QueryError v-if="clear.error.value" :error="clear.error.value" />
    <UTable
      :data="sync.issues"
      :columns="columns"
      caption="Git sync issues"
      :ui="{
        caption: 'sr-only',
        base: 'table-fixed border-separate border-spacing-0 min-w-[40rem]',
        thead: '[&>tr]:bg-elevated/50 [&>tr]:after:content-none',
        tbody: '[&>tr]:last:[&>td]:border-b-0',
        th: 'py-2 first:rounded-l-lg last:rounded-r-lg border-y border-default first:border-l last:border-r',
        td: 'border-b border-default align-top whitespace-normal',
        separator: 'h-0',
      }"
    >
      <template #path-cell="{ row }">
        <span class="font-mono break-all text-highlighted">{{ row.original.path }}</span>
      </template>
      <template #reason-cell="{ row }">
        <UBadge :label="row.original.reason.replaceAll('_', ' ')" :color="issueReasonColor[row.original.reason]" variant="subtle" class="whitespace-nowrap" />
      </template>
      <template #commit-cell="{ row }">
        <ULink
          v-if="remote"
          :to="commitUrl(remote, row.original.commit)"
          target="_blank"
          class="font-mono text-primary underline underline-offset-4"
          :aria-label="`Commit ${row.original.commit} on GitHub`"
        >
          {{ shortSha(row.original.commit) }}
        </ULink>
        <span v-else class="font-mono">{{ shortSha(row.original.commit) }}</span>
      </template>
      <template #at-cell="{ row }">
        <time class="whitespace-nowrap tabular" :datetime="row.original.at" :title="formatDateTime(row.original.at)">{{ formatRelative(row.original.at) }}</time>
      </template>
      <template #empty>
        <UEmpty icon="i-pixelarticons-check" title="No issues. Every file in Git is in the vault." variant="naked" />
      </template>
    </UTable>
  </template>

  <ConfirmModal
    v-model:open="confirmOpen"
    title="Clear the sync issues?"
    confirm-label="Clear issues"
    @confirm="clear.mutate(vault)"
  >
    <p>Kioku forgets this list. The files stay as they are in Git and in the vault. Later runs record new issues again.</p>
  </ConfirmModal>
</template>
