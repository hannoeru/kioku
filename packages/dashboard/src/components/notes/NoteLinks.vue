<script setup lang="ts">
import type { Note } from '../../api/types'

const props = defineProps<{ vault: string, links: NonNullable<Note['links']> }>()
</script>

<template>
  <section class="grid gap-5" aria-label="Links">
    <div>
      <h2 class="mb-1.5 font-semibold text-highlighted">
        Links to
      </h2>
      <ul v-if="props.links.outgoing.length" class="grid gap-2">
        <li v-for="(link, index) in props.links.outgoing" :key="index">
          <span class="block text-xs text-muted">{{ link.rel.replaceAll('_', ' ') }}</span>
          <ULink v-if="link.to_id" :to="{ name: 'note', params: { vault: props.vault, id: link.to_id } }" class="text-primary underline underline-offset-4">
            {{ link.to_title }}
          </ULink>
          <span v-else class="text-muted">{{ link.to_title }} <span class="text-dimmed">(no such note yet)</span></span>
        </li>
      </ul>
      <p v-else class="text-muted">
        No links.
      </p>
    </div>
    <div>
      <h2 class="mb-1.5 font-semibold text-highlighted">
        Linked from
      </h2>
      <ul v-if="props.links.incoming.length" class="grid gap-2">
        <li v-for="(link, index) in props.links.incoming" :key="index">
          <span class="block text-xs text-muted">{{ link.rel.replaceAll('_', ' ') }}</span>
          <ULink :to="{ name: 'note', params: { vault: props.vault, id: link.from_id } }" class="text-primary underline underline-offset-4">
            {{ link.from_title }}
          </ULink>
        </li>
      </ul>
      <p v-else class="text-muted">
        No other note links here.
      </p>
    </div>
  </section>
</template>
