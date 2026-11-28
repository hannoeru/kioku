<script setup lang="ts">
import type { ClientSummary } from '../../api/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { shallowRef } from 'vue'
import { useApi } from '../../api/client'
import { keys } from '../../api/queries'
import ConfirmModal from '../../components/ConfirmModal.vue'
import CopyButton from '../../components/CopyButton.vue'
import QueryError from '../../components/QueryError.vue'
import { formatEpochSeconds } from '../../lib/format'

const api = useApi()
const toast = useToast()
const queryClient = useQueryClient()

const setupUrl = `${window.location.origin}/setup`
const setupSentence = `Read ${setupUrl} and set up Kioku for me.`
const mcpUrl = `${window.location.origin}/mcp`
const installLinks = [
  { label: 'Add to Claude', href: `https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=Kioku&connectorUrl=${encodeURIComponent(mcpUrl)}` },
  { label: 'Add to Cursor', href: `cursor://anysphere.cursor-deeplink/mcp/install?name=kioku&config=${encodeURIComponent(btoa(JSON.stringify({ url: mcpUrl })))}` },
  { label: 'Add to VS Code', href: `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name: 'kioku', type: 'http', url: mcpUrl }))}` },
]
const commands = [
  { label: 'Copy the Claude Code command', text: `claude mcp add --transport http kioku ${mcpUrl}` },
  { label: 'Copy the Codex command', text: `codex mcp add kioku --url ${mcpUrl}` },
]

const clients = useQuery({ queryKey: keys.clients, queryFn: () => api.clients().then(response => response.clients) })
const revoking = shallowRef<ClientSummary>()
const confirmOpen = shallowRef(false)

const revoke = useMutation({
  mutationFn: (client: ClientSummary) => api.revokeClient(client.clientId),
  onSuccess: async (_result, client) => {
    toast.add({ title: `Revoked ${nameOf(client)}.`, color: 'success', icon: 'i-tabler-check' })
    await queryClient.invalidateQueries({ queryKey: keys.clients })
  },
})

function nameOf(client: ClientSummary): string {
  return client.clientName ?? client.clientDomain ?? 'Unnamed app'
}

function askRevoke(client: ClientSummary) {
  revoking.value = client
  confirmOpen.value = true
}
</script>

<template>
  <UPageCard
    title="Connect an agent"
    description="Say this sentence to ChatGPT, Claude or any other agent. The agent reads the setup guide and walks you through each step."
    variant="subtle"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <code class="min-w-0 break-all text-sm text-highlighted" aria-label="Sentence for the agent">{{ setupSentence }}</code>
      <CopyButton :text="setupSentence" label="Copy the sentence for the agent" />
    </div>
    <p class="text-sm text-muted">
      Setup guide: <a :href="setupUrl" target="_blank" rel="noopener" class="text-primary underline underline-offset-4">{{ setupUrl }}</a>
    </p>
    <div class="grid gap-2 border-t border-default pt-4">
      <p class="text-sm text-muted">
        Or add the server yourself. Each app asks you to confirm, then to sign in with GitHub.
      </p>
      <div class="flex flex-wrap gap-2">
        <UButton
          v-for="link in installLinks"
          :key="link.label"
          :label="link.label"
          :href="link.href"
          :target="link.href.startsWith('https:') ? '_blank' : undefined"
          rel="noopener"
          color="neutral"
          variant="outline"
          size="sm"
        />
      </div>
      <div v-for="command in commands" :key="command.label" class="flex flex-wrap items-center justify-between gap-3">
        <code class="min-w-0 break-all text-sm text-muted">{{ command.text }}</code>
        <CopyButton :text="command.text" :label="command.label" />
      </div>
    </div>
  </UPageCard>

  <UPageCard
    title="Connected clients"
    description="Apps that you approved with GitHub sign-in, such as Claude or ChatGPT. Revoke an app to end its access. It must ask you for consent again to come back."
    variant="naked"
  />

  <UPageCard variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'items-stretch' }">
    <div v-if="clients.error.value || revoke.error.value" class="grid gap-2 p-4 sm:px-6">
      <QueryError v-if="clients.error.value" :error="clients.error.value" @retry="clients.refetch()" />
      <QueryError v-if="revoke.error.value" :error="revoke.error.value" />
    </div>
    <div v-if="clients.isPending.value" class="grid gap-2 p-4 sm:px-6" role="status" aria-label="Loading apps">
      <USkeleton v-for="index in 2" :key="index" class="h-14 w-full" />
    </div>
    <UEmpty
      v-else-if="clients.data.value?.length === 0"
      icon="i-tabler-plug"
      title="No app is connected."
      description="Connect one from its MCP settings with the address of this server and /mcp."
      variant="naked"
      class="py-8"
    />
    <ul v-else-if="clients.data.value" class="divide-y divide-default">
      <li v-for="client in clients.data.value" :key="client.clientId" class="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div class="min-w-0 text-sm">
          <p class="font-medium text-highlighted">
            {{ nameOf(client) }}
          </p>
          <p v-if="client.clientDomain && client.clientName" class="text-muted">
            {{ client.clientDomain }}
          </p>
          <p class="text-muted">
            {{ client.scopes.join(', ') }}, {{ client.grants }} {{ client.grants === 1 ? 'approval' : 'approvals' }}
          </p>
          <p class="text-muted tabular">
            First approved {{ formatEpochSeconds(client.firstGrantAt) }}, last {{ formatEpochSeconds(client.lastGrantAt) }}
          </p>
        </div>
        <UButton
          label="Revoke"
          color="error"
          variant="outline"
          :aria-label="`Revoke ${nameOf(client)}`"
          :disabled="revoke.isPending.value"
          @click="askRevoke(client)"
        />
      </li>
    </ul>
  </UPageCard>

  <ConfirmModal
    v-model:open="confirmOpen"
    :title="`Revoke ${revoking ? nameOf(revoking) : ''}?`"
    confirm-label="Revoke app"
    danger
    @confirm="revoking && revoke.mutate(revoking)"
  >
    <p>The app loses access at once, and its sign-in ends. The next time it connects, Kioku shows the consent page again.</p>
  </ConfirmModal>
</template>
