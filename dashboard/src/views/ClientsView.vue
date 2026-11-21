<script setup lang="ts">
import type { ClientSummary } from '../api/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { shallowRef, useTemplateRef } from 'vue'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import QueryError from '../components/QueryError.vue'
import { formatEpochSeconds } from '../lib/format'

const api = useApi()
const queryClient = useQueryClient()
const confirm = useTemplateRef<InstanceType<typeof ConfirmDialog>>('confirm')

const clients = useQuery({ queryKey: keys.clients, queryFn: () => api.clients().then(response => response.clients) })
const revoking = shallowRef<ClientSummary>()
const revoked = shallowRef<string>()

const revoke = useMutation({
  mutationFn: (client: ClientSummary) => api.revokeClient(client.clientId),
  onSuccess: async (_result, client) => {
    revoked.value = nameOf(client)
    await queryClient.invalidateQueries({ queryKey: keys.clients })
  },
})

function nameOf(client: ClientSummary): string {
  return client.clientName ?? client.clientDomain ?? 'Unnamed app'
}

function askRevoke(client: ClientSummary) {
  revoking.value = client
  revoked.value = undefined
  confirm.value?.open()
}
</script>

<template>
  <section class="max-w-56rem grid gap-6" aria-labelledby="clients-title">
    <div>
      <h1 id="clients-title" class="page-title mt-0 mb-2">
        Connected apps
      </h1>
      <p class="hint m-0 max-w-40rem">
        Apps that you approved with GitHub sign-in, such as Claude or ChatGPT. Revoke an app to end its access. It must ask you for consent again to come back.
      </p>
    </div>
    <p v-if="revoked" class="panel p-3 m-0" role="status">
      Revoked {{ revoked }}.
    </p>
    <QueryError v-if="revoke.error.value" :error="revoke.error.value" />
    <QueryError v-if="clients.error.value" :error="clients.error.value" @retry="clients.refetch()" />
    <p v-else-if="clients.isPending.value" class="hint" role="status">
      Loading apps…
    </p>
    <p v-else-if="clients.data.value?.length === 0" class="hint">
      No app is connected. Connect one from its MCP settings with the address of this server and /mcp.
    </p>
    <ul v-else-if="clients.data.value" class="list">
      <li v-for="client in clients.data.value" :key="client.clientId" class="item">
        <div>
          <p class="m-0 font-semibold">
            {{ nameOf(client) }}
          </p>
          <p v-if="client.clientDomain && client.clientName" class="hint m-0">
            {{ client.clientDomain }}
          </p>
          <p class="hint m-0">
            {{ client.scopes.join(', ') }}, {{ client.grants }} {{ client.grants === 1 ? 'approval' : 'approvals' }}
          </p>
          <p class="hint m-0 tabular">
            First approved {{ formatEpochSeconds(client.firstGrantAt) }}, last {{ formatEpochSeconds(client.lastGrantAt) }}
          </p>
        </div>
        <button type="button" class="btn" :aria-label="`Revoke ${nameOf(client)}`" :disabled="revoke.isPending.value" @click="askRevoke(client)">
          Revoke
        </button>
      </li>
    </ul>

    <ConfirmDialog ref="confirm" :title="`Revoke ${revoking ? nameOf(revoking) : ''}?`" confirm-label="Revoke app" danger @confirm="revoking && revoke.mutate(revoking)">
      <p class="m-0">
        The app loses access at once, and its sign-in ends. The next time it connects, Kioku shows the consent page again.
      </p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.list {
  margin: 0;
  padding: 0;
  list-style: none;
  border-block-start: 1px solid var(--rule);
}

.item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 1rem;
  padding: 0.85rem 0;
  border-block-end: 1px solid var(--rule);
}
</style>
