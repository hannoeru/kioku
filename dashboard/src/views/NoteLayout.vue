<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import NoteBadges from '../components/NoteBadges.vue'
import QueryError from '../components/QueryError.vue'
import { useVault } from '../composables/useVault'

const api = useApi()
const route = useRoute()
const vault = useVault()
const id = computed(() => String(route.params.id))

const note = useQuery(() => ({
  queryKey: keys.note(vault.value, id.value),
  queryFn: () => api.note(vault.value, id.value).then(response => response.note),
}))

const tabs = computed(() => [
  { name: 'note', label: 'Read' },
  { name: 'note-edit', label: 'Edit' },
  { name: 'note-history', label: 'History' },
  { name: 'note-forget', label: 'Archive or delete' },
].map(tab => ({ ...tab, to: { name: tab.name, params: { vault: vault.value, id: id.value } } })))
</script>

<template>
  <article class="max-w-68rem" aria-labelledby="note-title">
    <QueryError v-if="note.error.value" :error="note.error.value" @retry="note.refetch()" />
    <p v-else-if="note.isPending.value" class="hint" role="status">
      Loading the note…
    </p>
    <template v-else-if="note.data.value">
      <header class="head">
        <p class="m-0 hint">
          {{ note.data.value.path }}
        </p>
        <h1 id="note-title" class="title">
          {{ note.data.value.title }}
        </h1>
        <NoteBadges :type="note.data.value.type" :status="note.data.value.status" :pinned="note.data.value.pinned" :tags="note.data.value.tags" />
        <p v-if="note.data.value.superseded_by" class="mt-3 mb-0">
          A newer note replaces this one.
          <RouterLink :to="{ name: 'note', params: { vault, id: note.data.value.superseded_by } }">
            Open the newer note
          </RouterLink>
        </p>
      </header>
      <nav class="tabs" aria-label="Note">
        <RouterLink v-for="tab in tabs" :key="tab.name" class="tab" :to="tab.to" exact-active-class="tab-current">
          {{ tab.label }}
        </RouterLink>
      </nav>
      <RouterView v-slot="{ Component }">
        <component :is="Component" :note="note.data.value" :vault="vault" />
      </RouterView>
    </template>
  </article>
</template>

<style scoped>
.head {
  margin-block-end: 1.25rem;
}

.title {
  margin: 0.25rem 0 0.75rem;
  font-family: var(--serif);
  font-size: clamp(1.6rem, 1.2rem + 1.6vw, 2.3rem);
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: 0.01em;
}

.tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  margin-block-end: 1.75rem;
  border-block-end: 1px solid var(--rule);
}

.tab {
  padding: 0.5rem 0.85rem;
  margin-block-end: -1px;
  border-block-end: 2px solid transparent;
  color: var(--muted);
  text-decoration: none;
}

.tab:hover {
  color: var(--ink);
}

.tab-current {
  border-block-end-color: var(--ai);
  color: var(--ink);
  font-weight: 600;
}
</style>
