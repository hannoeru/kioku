<script setup lang="ts">
import GithubBackup from '../../components/backups/GithubBackup.vue'
import SnapshotList from '../../components/backups/SnapshotList.vue'
import { nightlyTime } from '../../lib/format'

const time = nightlyTime()
</script>

<template>
  <UPageCard
    title="Backups"
    :description="`Every night at ${time}, Kioku saves a snapshot of the whole vault in R2 and, when you set it up, commits the notes to a GitHub repository.`"
    variant="naked"
  />
  <SnapshotList />
  <GithubBackup />
</template>
