<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useSession } from './api/queries'
import DashboardShell from './components/DashboardShell.vue'
import QueryError from './components/QueryError.vue'
import SignInLayout from './components/SignInLayout.vue'

const route = useRoute()
const session = useSession()

function reload() {
  window.location.reload()
}
</script>

<template>
  <UApp :toaster="{ position: 'bottom-right' }">
    <SignInLayout v-if="route.meta.signIn" />
    <DashboardShell v-else-if="session.data.value" :session="session.data.value" />
    <div v-else class="flex min-h-dvh items-center justify-center p-6">
      <QueryError v-if="session.error.value" class="max-w-md" :error="session.error.value" @retry="reload" />
      <p v-else class="text-muted" role="status">
        Loading your session…
      </p>
    </div>
  </UApp>
</template>
