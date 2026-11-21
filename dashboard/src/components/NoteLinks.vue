<script setup lang="ts">
import type { Note } from '../api/types'

const props = defineProps<{ vault: string, links: NonNullable<Note['links']> }>()
</script>

<template>
  <section class="links" aria-labelledby="links-out">
    <h2 id="links-out" class="heading">
      Links to
    </h2>
    <ul v-if="props.links.outgoing.length" class="list">
      <li v-for="(link, index) in props.links.outgoing" :key="index">
        <span class="rel">{{ link.rel.replaceAll('_', ' ') }}</span>
        <RouterLink v-if="link.to_id" :to="{ name: 'note', params: { vault: props.vault, id: link.to_id } }">
          {{ link.to_title }}
        </RouterLink>
        <span v-else class="unresolved">{{ link.to_title }} <span class="hint">(no such note yet)</span></span>
      </li>
    </ul>
    <p v-else class="hint m-0">
      No links.
    </p>

    <h2 class="heading heading-next">
      Linked from
    </h2>
    <ul v-if="props.links.incoming.length" class="list">
      <li v-for="(link, index) in props.links.incoming" :key="index">
        <span class="rel">{{ link.rel.replaceAll('_', ' ') }}</span>
        <RouterLink :to="{ name: 'note', params: { vault: props.vault, id: link.from_id } }">
          {{ link.from_title }}
        </RouterLink>
      </li>
    </ul>
    <p v-else class="hint m-0">
      No other note links here.
    </p>
  </section>
</template>

<style scoped>
.heading {
  margin: 0 0 0.4rem;
  font-size: 0.95rem;
  font-weight: 600;
}

.heading-next {
  margin-block-start: 1.25rem;
}

.list {
  display: grid;
  gap: 0.4rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.rel {
  display: block;
  font-size: 0.8rem;
  color: var(--muted);
}

.unresolved {
  color: var(--muted);
}
</style>
