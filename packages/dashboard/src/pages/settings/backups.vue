<script setup lang="ts">
import BackupTime from '../../components/backups/BackupTime.vue'
import GithubBackup from '../../components/backups/GithubBackup.vue'
import SnapshotList from '../../components/backups/SnapshotList.vue'
</script>

<template>
  <UPageCard
    title="Backups"
    description="Every night at the backup time, Kioku saves a snapshot of the whole vault in R2 and, when you set it up, commits the notes to a GitHub repository."
    variant="naked"
  />
  <BackupTime />
  <SnapshotList />
  <GithubBackup />
</template>
