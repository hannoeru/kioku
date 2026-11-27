<script setup lang="ts">
import { useApi } from '../../api/client'

const api = useApi()
</script>

<template>
  <UPageCard
    title="Export"
    description="Download all notes as a zip of Markdown files with a manifest. Every note is in it, also the archived and superseded ones. kioku import reads the same format."
    variant="naked"
  />

  <UPageCard variant="subtle">
    <div>
      <UButton
        :to="api.exportUrl"
        external
        download
        label="Export as zip"
        icon="i-tabler-download"
        color="neutral"
        variant="outline"
        aria-label="Export all notes as a zip"
      />
    </div>
  </UPageCard>
</template>
