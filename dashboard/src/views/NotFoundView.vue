<script setup lang="ts">
import { useVault } from '../composables/useVault'

const vault = useVault()
</script>

<template>
  <section class="max-w-40rem" aria-labelledby="missing-title">
    <h1 id="missing-title" class="page-title mt-0">
      This page does not exist
    </h1>
    <p>Check the address, or go back to your notes.</p>
    <RouterLink v-if="vault" :to="{ name: 'notes', params: { vault } }">
      Open notes
    </RouterLink>
  </section>
</template>
