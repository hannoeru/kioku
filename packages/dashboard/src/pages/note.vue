<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'
import { useMutation, useQuery } from '@tanstack/vue-query'
import { computed, shallowRef } from 'vue'
import { useRoute } from 'vue-router'
import { ApiFailure, useApi } from '../api/client'
import { keys, useNoteChanged } from '../api/queries'
import NoteBadges from '../components/notes/NoteBadges.vue'
import NoteForgetModal from '../components/notes/NoteForgetModal.vue'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'
import { signInAgainAction } from '../lib/session'

const api = useApi()
const route = useRoute()
const vault = useVault()
const id = computed(() => String(route.params.id))

const note = useQuery(() => ({
  queryKey: keys.note(vault.value, id.value),
  queryFn: () => api.note(vault.value, id.value).then(response => response.note),
}))

const forgetOpen = shallowRef(false)
const readOnly = computed(() => note.data.value?.read_only ?? null)

const toast = useToast()
const noteChanged = useNoteChanged()
const canUnarchive = computed(() => !readOnly.value && note.data.value?.status === 'archived' && !note.data.value.superseded_by)
const unarchive = useMutation({
  mutationFn: (version: number) => api.unarchiveNote(vault.value, id.value, { if_version: version }),
  onSuccess: async (result) => {
    toast.add(result.status === 'unarchived'
      ? { title: 'Active again.', description: 'Search and agents see this note again.', color: 'success', icon: 'i-tabler-arrow-back-up' }
      : { title: 'This note changed. Check it and try again.', color: 'warning', icon: 'i-tabler-alert-square-rounded' })
    await noteChanged(vault.value, id.value)
  },
  onError: (error) => {
    toast.add({
      title: 'Kioku could not un-archive this note.',
      description: error.message,
      color: 'error',
      icon: 'i-tabler-alert-square-rounded',
      actions: error instanceof ApiFailure && error.status === 401 ? [signInAgainAction(route.fullPath)] : undefined,
    })
  },
})

const tabs = computed<NavigationMenuItem[]>(() => [
  { label: 'Read', icon: 'i-tabler-book', name: 'note' },
  ...(readOnly.value ? [] : [{ label: 'Edit', icon: 'i-tabler-pencil', name: 'note-edit' }]),
  { label: 'History', icon: 'i-tabler-clock', name: 'note-history' },
].map(({ name, ...tab }) => ({
  ...tab,
  to: { name, params: { vault: vault.value, id: id.value }, query: route.query },
  exact: true,
})))

const listLink = computed(() => ({ name: 'notes', params: { vault: vault.value }, query: route.query }))
</script>

<template>
  <UDashboardPanel id="note" :ui="{ body: 'gap-5' }">
    <template #header>
      <UDashboardNavbar :title="note.data.value?.title ?? 'Note'" :toggle="false" :ui="{ title: 'font-serif text-lg' }">
        <template #leading>
          <UTooltip text="Back to the list">
            <UButton icon="i-tabler-x" color="neutral" variant="ghost" class="-ms-1.5" :to="listLink" aria-label="Close the note" />
          </UTooltip>
        </template>
        <template #right>
          <UTooltip text="Show in graph">
            <UButton
              icon="i-tabler-chart-dots-3"
              color="neutral"
              variant="ghost"
              :to="{ name: 'graph', params: { vault }, query: { focus: id } }"
              aria-label="Show in graph"
            />
          </UTooltip>
          <UTooltip text="Activity of this note">
            <UButton
              icon="i-tabler-list-check"
              color="neutral"
              variant="ghost"
              :to="{ name: 'activity', params: { vault }, query: { note_id: id } }"
              aria-label="Activity of this note"
            />
          </UTooltip>
          <UButton
            v-if="canUnarchive"
            label="Unarchive"
            icon="i-tabler-arrow-back-up"
            color="neutral"
            variant="outline"
            :loading="unarchive.isPending.value"
            :ui="{ label: 'max-sm:sr-only' }"
            @click="unarchive.mutate(note.data.value!.version)"
          />
          <UButton
            v-if="note.data.value && !readOnly"
            label="Archive or delete"
            icon="i-tabler-archive"
            color="neutral"
            variant="outline"
            :ui="{ label: 'max-sm:sr-only' }"
            @click="forgetOpen = true"
          />
        </template>
      </UDashboardNavbar>
      <UDashboardToolbar>
        <UNavigationMenu :items="tabs" highlight class="-mx-1 flex-1" aria-label="Note" />
      </UDashboardToolbar>
    </template>

    <template #body>
      <QueryError v-if="note.error.value" :error="note.error.value" @retry="note.refetch()" />
      <div v-else-if="note.isPending.value" class="space-y-3" role="status" aria-label="Loading the note">
        <USkeleton class="h-4 w-48" />
        <USkeleton class="h-5 w-64" />
        <USkeleton class="h-40 w-full" />
      </div>
      <template v-else-if="note.data.value">
        <header class="space-y-2">
          <p class="text-sm text-muted">
            {{ note.data.value.path }}
          </p>
          <NoteBadges :type="note.data.value.type" :status="note.data.value.status" :pinned="note.data.value.pinned" :tags="note.data.value.tags" />
          <UAlert
            v-if="note.data.value.superseded_by"
            color="warning"
            variant="subtle"
            icon="i-tabler-refresh"
            title="A newer note replaces this one."
            :actions="[{ label: 'Open the newer note', color: 'warning', variant: 'outline', to: { name: 'note', params: { vault, id: note.data.value.superseded_by } } }]"
            orientation="horizontal"
          />
          <UAlert
            v-if="readOnly"
            color="neutral"
            variant="subtle"
            icon="i-tabler-lock"
            :title="`Read-only: this note comes from the collection ${readOnly.collection}.`"
            :description="`Change the file ${readOnly.file} and run kioku collection sync.`"
          />
        </header>
        <RouterView v-slot="{ Component }">
          <component :is="Component" :key="id" :note="note.data.value" :vault="vault" />
        </RouterView>
        <NoteForgetModal v-model:open="forgetOpen" :note="note.data.value" :vault="vault" />
      </template>
    </template>
  </UDashboardPanel>
</template>
