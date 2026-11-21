<script setup lang="ts">
import type { Note } from '../api/types'
import { computed } from 'vue'
import MarkdownBody from '../components/MarkdownBody'
import NoteLinks from '../components/NoteLinks.vue'
import { formatDateTime } from '../lib/format'

const props = defineProps<{ note: Note, vault: string }>()

const facts = computed(() => [
  { label: 'Version', value: String(props.note.version) },
  { label: 'Topic key', value: props.note.topic_key ?? 'None' },
  { label: 'Created', value: formatDateTime(props.note.created_at) },
  { label: 'Updated', value: formatDateTime(props.note.updated_at) },
  { label: 'Note ID', value: props.note.id },
])
</script>

<template>
  <div class="read">
    <section aria-label="Note text">
      <MarkdownBody v-if="props.note.body.trim()" :body="props.note.body" :vault="props.vault" :links="props.note.links?.outgoing" />
      <p v-else class="hint">
        This note has no text.
      </p>
    </section>
    <aside class="side" aria-label="About this note">
      <dl class="facts">
        <div v-for="fact in facts" :key="fact.label">
          <dt>{{ fact.label }}</dt>
          <dd class="tabular">
            {{ fact.value }}
          </dd>
        </div>
        <div v-if="props.note.supersedes">
          <dt>Replaces</dt>
          <dd>
            <RouterLink :to="{ name: 'note', params: { vault: props.vault, id: props.note.supersedes } }">
              The older note
            </RouterLink>
          </dd>
        </div>
      </dl>
      <NoteLinks v-if="props.note.links" :vault="props.vault" :links="props.note.links" />
      <RouterLink class="hint" :to="{ name: 'audit', params: { vault: props.vault }, query: { note_id: props.note.id } }">
        Audit log for this note
      </RouterLink>
    </aside>
  </div>
</template>

<style scoped>
.read {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(14rem, 18rem);
  gap: 2.5rem;
  align-items: start;
}

.side {
  display: grid;
  gap: 1.5rem;
  padding-inline-start: 1.5rem;
  border-inline-start: 1px solid var(--rule);
  font-size: 0.92rem;
}

.facts {
  display: grid;
  gap: 0.6rem;
  margin: 0;
}

.facts dt {
  color: var(--muted);
  font-size: 0.82rem;
}

.facts dd {
  margin: 0;
}

@media (max-width: 56rem) {
  .read {
    grid-template-columns: 1fr;
  }

  .side {
    padding-inline-start: 0;
    border-inline-start: 0;
    padding-block-start: 1.5rem;
    border-block-start: 1px solid var(--rule);
  }
}
</style>
