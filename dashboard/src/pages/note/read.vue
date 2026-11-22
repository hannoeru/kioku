<script setup lang="ts">
import type { Note } from '../../api/types'
import { computed } from 'vue'
import MarkdownBody from '../../components/notes/MarkdownBody'
import NoteLinks from '../../components/notes/NoteLinks.vue'
import { formatDateTime } from '../../lib/format'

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
  <div class="@container">
    <div class="grid items-start gap-8 @3xl:grid-cols-[minmax(0,1fr)_16rem]">
      <section aria-label="Note text" class="min-w-0">
        <MarkdownBody v-if="props.note.body.trim()" :body="props.note.body" :vault="props.vault" :links="props.note.links?.outgoing" />
        <UEmpty v-else icon="i-pixelarticons-file" title="This note has no text." variant="naked" />
      </section>
      <aside class="grid gap-6 border-default text-sm max-@3xl:border-t max-@3xl:pt-6 @3xl:border-s @3xl:ps-6" aria-label="About this note">
        <dl class="grid gap-2.5">
          <div v-for="fact in facts" :key="fact.label">
            <dt class="text-xs text-muted">
              {{ fact.label }}
            </dt>
            <dd class="break-all text-highlighted tabular">
              {{ fact.value }}
            </dd>
          </div>
          <div v-if="props.note.supersedes">
            <dt class="text-xs text-muted">
              Replaces
            </dt>
            <dd>
              <ULink :to="{ name: 'note', params: { vault: props.vault, id: props.note.supersedes } }" class="text-primary underline underline-offset-4">
                The older note
              </ULink>
            </dd>
          </div>
        </dl>
        <NoteLinks v-if="props.note.links" :vault="props.vault" :links="props.note.links" />
      </aside>
    </div>
  </div>
</template>
