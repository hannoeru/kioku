<script setup lang="ts">
import type { GithubBackupRun } from '../../api/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, reactive, watch } from 'vue'
import * as z from 'zod'
import { useApi } from '../../api/client'
import { keys } from '../../api/queries'
import { formatBackupTime, formatDateTime, formatRelative } from '../../lib/format'
import QueryError from '../QueryError.vue'

const DOCS_URL = 'https://github.com/hannoeru/kioku/blob/main/docs/backups.md'

const api = useApi()
const toast = useToast()
const queryClient = useQueryClient()

const backups = useQuery({ queryKey: keys.backups, queryFn: () => api.backups() })
const github = computed(() => backups.data.value?.github)
const target = computed(() => backups.data.value?.settings.github ?? null)
const backupTime = computed(() => backups.data.value ? formatBackupTime(backups.data.value.settings) : 'the backup time')

const schema = z.object({
  repository: z.string().trim().regex(/^[a-z\d][a-z\d-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/i, 'Write <owner>/<name>, for example octocat/kioku-backup.'),
  branch: z.string().trim().min(1, 'Give a branch.').max(255),
})
const draft = reactive({ repository: '', branch: 'main' })

watch(target, (value) => {
  draft.repository = value?.repository ?? ''
  draft.branch = value?.branch ?? 'main'
}, { immediate: true })

const changed = computed(() => draft.repository.trim() !== (target.value?.repository ?? '') || draft.branch.trim() !== (target.value?.branch ?? 'main'))

const save = useMutation({
  mutationFn: (value: { repository: string, branch: string } | null) => api.updateBackups({ github: value }),
  onSuccess: (data) => {
    queryClient.setQueryData(keys.backups, data)
    toast.add({
      title: data.settings.github
        ? `Kioku backs up to ${data.settings.github.repository}, branch ${data.settings.github.branch}.`
        : 'Kioku no longer backs up to GitHub.',
      color: 'success',
      icon: 'i-tabler-check',
    })
  },
})

function submit() {
  save.mutate({ repository: draft.repository.trim(), branch: draft.branch.trim() })
}

const runNow = useMutation({
  mutationFn: () => api.backUpToGithub(),
  onSuccess: async ({ run }) => {
    toast.add(runToast(run))
    await queryClient.invalidateQueries({ queryKey: keys.backups })
  },
  onError: () => queryClient.invalidateQueries({ queryKey: keys.backups }),
})

function files(count: number): string {
  return `${count} changed ${count === 1 ? 'file' : 'files'}`
}

function runToast(run: GithubBackupRun) {
  switch (run.result) {
    case 'committed':
      return { title: `Committed ${files(run.changed_files)}.`, color: 'success' as const, icon: 'i-tabler-git-commit' }
    case 'unchanged':
      return { title: 'Nothing changed since the last backup.', color: 'neutral' as const, icon: 'i-tabler-check' }
    case 'failed':
      return { title: 'The backup to GitHub failed.', color: 'error' as const, icon: 'i-tabler-alert-triangle' }
  }
}

const resultBadge = {
  committed: { label: 'Committed', color: 'success' },
  unchanged: { label: 'No changes', color: 'neutral' },
  failed: { label: 'Failed', color: 'error' },
} as const

const running = computed(() => runNow.isPending.value || github.value?.running_since != null)
const canRun = computed(() => github.value?.set_up === true && target.value !== null && !running.value)
</script>

<template>
  <UPageCard title="Backup to GitHub" variant="subtle">
    <p class="text-sm text-muted">
      Every night at {{ backupTime }}, Kioku commits each note as a Markdown file in <code class="text-highlighted">notes/</code>, the same files as the export, and a <code class="text-highlighted">kioku-manifest.json</code>. Each run makes one commit with only the changed files. Other files in the repository stay as they are.
    </p>

    <QueryError v-if="backups.error.value" :error="backups.error.value" @retry="backups.refetch()" />
    <div v-else-if="backups.isPending.value" class="grid gap-2" role="status" aria-label="Loading the GitHub backup">
      <USkeleton class="h-10 w-full" />
      <USkeleton class="h-24 w-full" />
    </div>

    <template v-else-if="github">
      <UAlert
        v-if="!github.set_up"
        color="warning"
        variant="subtle"
        icon="i-tabler-brand-github"
        title="Backup to GitHub is not set up"
      >
        <template #description>
          <p>The Worker needs the App ID and a private key of the GitHub App that you use for sign-in.</p>
          <ol class="mt-2 list-decimal space-y-1 ps-5">
            <li>In the settings of the GitHub App, set Repository permissions, Contents, to Read and write.</li>
            <li>Install the App on the repository for the backup, with only that repository selected.</li>
            <li>Generate a private key, then store the App ID and the key as the Worker secrets GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY.</li>
          </ol>
          <ULink :to="DOCS_URL" target="_blank" class="mt-2 inline-block font-medium underline">
            Read the setup steps in docs/backups.md
          </ULink>
        </template>
      </UAlert>

      <UForm :schema="schema" :state="draft" class="grid gap-4 sm:grid-cols-[1fr_12rem_auto] sm:items-start" aria-label="GitHub backup repository" @submit="submit">
        <UFormField label="Repository" name="repository" required>
          <UInput v-model="draft.repository" placeholder="octocat/kioku-backup" autocomplete="off" spellcheck="false" class="w-full" />
        </UFormField>
        <UFormField label="Branch" name="branch" required>
          <UInput v-model="draft.branch" autocomplete="off" spellcheck="false" class="w-full" />
        </UFormField>
        <UButton type="submit" label="Save" :disabled="!changed" :loading="save.isPending.value" class="sm:mt-6" />
      </UForm>
      <QueryError v-if="save.error.value" :error="save.error.value" />

      <div v-if="target" class="grid gap-3 rounded-lg border border-default p-4" aria-label="Last GitHub backup">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="min-w-0 text-sm">
            <p class="flex flex-wrap items-center gap-2 font-medium text-highlighted">
              <template v-if="github.running_since">
                <UBadge label="Running" color="primary" variant="subtle" size="sm" icon="i-tabler-loader-2" />
                Started <time :datetime="github.running_since">{{ formatRelative(github.running_since) }}</time>
              </template>
              <template v-else-if="github.last_run">
                <UBadge :label="resultBadge[github.last_run.result].label" :color="resultBadge[github.last_run.result].color" variant="subtle" size="sm" />
                <time :datetime="github.last_run.finished_at" :title="formatDateTime(github.last_run.finished_at)">{{ formatRelative(github.last_run.finished_at) }}</time>
              </template>
              <template v-else>
                No backup yet
              </template>
            </p>
            <p class="text-muted">
              <template v-if="github.last_run?.result === 'committed'">
                {{ files(github.last_run.changed_files) }}.
              </template>
              <template v-else-if="github.last_run?.result === 'unchanged'">
                Nothing changed since the commit before.
              </template>
              <template v-else-if="!github.last_run && github.set_up">
                The first backup runs at {{ backupTime }}, or back up now.
              </template>
              <template v-else-if="!github.last_run">
                The backup starts after the setup above.
              </template>
              <ULink v-if="github.last_commit" :to="github.last_commit.url" target="_blank" class="font-medium text-primary">
                Open the last commit
              </ULink>
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <UButton
              label="Stop"
              color="neutral"
              variant="ghost"
              :disabled="save.isPending.value"
              aria-label="Stop the backup to GitHub"
              @click="save.mutate(null)"
            />
            <UButton
              label="Back up now"
              icon="i-tabler-cloud-upload"
              :loading="runNow.isPending.value"
              :disabled="!canRun"
              @click="runNow.mutate()"
            />
          </div>
        </div>
        <UAlert
          v-if="github.last_run?.result === 'failed'"
          color="error"
          variant="subtle"
          icon="i-tabler-alert-triangle"
          title="The last backup failed"
          :description="github.last_run.error ?? undefined"
        />
        <QueryError v-if="runNow.error.value" :error="runNow.error.value" />
      </div>
    </template>
  </UPageCard>
</template>
