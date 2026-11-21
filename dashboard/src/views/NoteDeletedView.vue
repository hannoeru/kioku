<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useVault } from '../composables/useVault'
import { formatDate } from '../lib/format'

interface DeletedState {
  title?: unknown
  do_point_in_time_recovery_until?: unknown
  r2_snapshots_until?: unknown
}

const vault = useVault()

const state = (useRouter().options.history.state ?? {}) as DeletedState
const title = typeof state.title === 'string' ? state.title : undefined
const recoveryUntil = typeof state.do_point_in_time_recovery_until === 'string' ? state.do_point_in_time_recovery_until : undefined
const snapshotsUntil = typeof state.r2_snapshots_until === 'string' ? state.r2_snapshots_until : undefined
</script>

<template>
  <section class="max-w-44rem" aria-labelledby="deleted-title">
    <h1 id="deleted-title" class="page-title mt-0">
      Note deleted
    </h1>
    <p v-if="title">
      Kioku deleted “{{ title }}” from the vault {{ vault }}.
    </p>
    <template v-if="recoveryUntil && snapshotsUntil">
      <p>Copies of it can still exist in backups until these dates. After them, the note is gone everywhere.</p>
      <dl class="panel p-4 grid gap-3 m-0">
        <div>
          <dt class="hint">
            Durable Object point-in-time recovery
          </dt>
          <dd class="m-0 tabular">
            <time :datetime="recoveryUntil">{{ formatDate(recoveryUntil) }}</time>
          </dd>
        </div>
        <div>
          <dt class="hint">
            Nightly R2 snapshots
          </dt>
          <dd class="m-0 tabular">
            <time :datetime="snapshotsUntil">{{ formatDate(snapshotsUntil) }}</time>
          </dd>
        </div>
      </dl>
    </template>
    <p class="mt-6">
      <RouterLink :to="{ name: 'notes', params: { vault: vault } }">
        Back to notes
      </RouterLink>
    </p>
  </section>
</template>
