<script setup lang="ts">
import type { CreateTokenBody, CreateTokenResponse, TokenSummary } from '../../api/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, shallowRef } from 'vue'
import { useApi } from '../../api/client'
import { keys, useVaults } from '../../api/queries'
import ConfirmModal from '../../components/ConfirmModal.vue'
import CopyButton from '../../components/CopyButton.vue'
import QueryError from '../../components/QueryError.vue'
import TokenCreateForm from '../../components/settings/TokenCreateForm.vue'
import { useReturnFocus } from '../../composables/useReturnFocus'
import { formatEpochSeconds } from '../../lib/format'

const api = useApi()
const toast = useToast()
const queryClient = useQueryClient()
const vaults = useVaults()

const tokens = useQuery({ queryKey: keys.tokens, queryFn: () => api.tokens().then(response => response.tokens) })

const created = shallowRef<CreateTokenResponse>()
const revoking = shallowRef<TokenSummary>()
const confirmOpen = shallowRef(false)
const formKey = shallowRef(0)

const create = useMutation({
  mutationFn: api.createToken,
  onSuccess: async (result) => {
    created.value = result
    formKey.value++
    await queryClient.invalidateQueries({ queryKey: keys.tokens })
  },
})

const revoke = useMutation({
  mutationFn: (token: TokenSummary) => api.revokeToken(token.id),
  onSuccess: async (_result, token) => {
    toast.add({ title: `Revoked “${token.name}”.`, color: 'success', icon: 'i-tabler-check' })
    await queryClient.invalidateQueries({ queryKey: keys.tokens })
  },
})

const createdOpen = computed({
  get: () => created.value !== undefined,
  set: (value) => {
    if (!value)
      dismiss()
  },
})

const createdFocus = useReturnFocus(createdOpen)

function onCreate(body: CreateTokenBody) {
  createdFocus.remember()
  create.mutate(body)
}

function askRevoke(token: TokenSummary) {
  revoking.value = token
  confirmOpen.value = true
}

const statusBadge = {
  active: { label: 'Active', color: 'success' },
  expired: { label: 'Expired', color: 'neutral' },
  revoked: { label: 'Revoked', color: 'error' },
} as const

function lifetime(token: TokenSummary): string {
  const created = `Created ${formatEpochSeconds(token.createdAt)}`
  if (token.status === 'revoked' && token.revokedAt !== null)
    return `${created}, revoked ${formatEpochSeconds(token.revokedAt)}`
  if (token.status === 'expired')
    return `${created}, expired ${formatEpochSeconds(token.expiresAt)}`
  return `${created}, expires ${formatEpochSeconds(token.expiresAt)}`
}

const activeCount = computed(() => tokens.data.value?.filter(token => token.status === 'active').length ?? 0)

function dismiss() {
  created.value = undefined
  create.reset()
}
</script>

<template>
  <UPageCard
    title="Personal access tokens"
    description="A token lets a headless agent or script use Kioku without signing in. Kioku stores only a hash of it."
    variant="naked"
  />

  <UPageCard title="Create a token" variant="subtle">
    <TokenCreateForm v-if="vaults.data.value" :key="formKey" :vaults="vaults.data.value" :busy="create.isPending.value" @create="onCreate" />
    <QueryError v-if="vaults.error.value" :error="vaults.error.value" @retry="vaults.refetch()" />
    <QueryError v-if="create.error.value" :error="create.error.value" />
  </UPageCard>

  <UPageCard
    title="Tokens"
    :description="tokens.data.value ? `${activeCount} active of ${tokens.data.value.length} created. Expired and revoked tokens stay in the list and no longer work.` : undefined"
    variant="naked"
  />

  <UPageCard variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'items-stretch' }">
    <div v-if="tokens.error.value || revoke.error.value" class="grid gap-2 p-4 sm:px-6">
      <QueryError v-if="tokens.error.value" :error="tokens.error.value" @retry="tokens.refetch()" />
      <QueryError v-if="revoke.error.value" :error="revoke.error.value" />
    </div>
    <div v-if="tokens.isPending.value" class="grid gap-2 p-4 sm:px-6" role="status" aria-label="Loading tokens">
      <USkeleton v-for="index in 2" :key="index" class="h-14 w-full" />
    </div>
    <UEmpty v-else-if="tokens.data.value?.length === 0" icon="i-tabler-key" title="No tokens yet." variant="naked" class="py-8" />
    <ul v-else-if="tokens.data.value" class="divide-y divide-default">
      <li v-for="token in tokens.data.value" :key="token.id" class="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div class="min-w-0 text-sm" :class="{ 'opacity-70': token.status !== 'active' }">
          <p class="flex items-center gap-2 font-medium text-highlighted">
            {{ token.name }}
            <UBadge :label="statusBadge[token.status].label" :color="statusBadge[token.status].color" variant="subtle" size="sm" />
          </p>
          <p class="text-muted">
            {{ token.scopes.join(', ') }} on {{ token.vaults.join(', ') }}
          </p>
          <p class="text-muted tabular">
            {{ lifetime(token) }}
          </p>
        </div>
        <UButton
          v-if="token.status === 'active'"
          label="Revoke"
          color="error"
          variant="outline"
          :aria-label="`Revoke ${token.name}`"
          :disabled="revoke.isPending.value"
          @click="askRevoke(token)"
        />
      </li>
    </ul>
  </UPageCard>

  <UModal
    v-model:open="createdOpen"
    title="Copy your new token now"
    :description="created ? `This is the only time Kioku shows “${created.record.name}”.` : undefined"
    :dismissible="false"
    :close="false"
    :content="createdFocus.content"
  >
    <template #body>
      <div class="grid gap-3">
        <p class="text-sm text-muted">
          Store it in your agent's secret store or a password manager.
        </p>
        <div class="flex flex-wrap items-center gap-3">
          <code id="new-token" class="min-w-0 flex-1 rounded-md bg-elevated px-3 py-2 font-mono text-sm break-all select-all">{{ created?.token }}</code>
          <CopyButton v-if="created" :text="created.token" label="Copy the new token" />
        </div>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end">
        <UButton label="I saved the token" @click="dismiss" />
      </div>
    </template>
  </UModal>

  <ConfirmModal
    v-model:open="confirmOpen"
    :title="`Revoke “${revoking?.name}”?`"
    confirm-label="Revoke token"
    danger
    @confirm="revoking && revoke.mutate(revoking)"
  >
    <p>Any agent that uses this token loses access at once. You cannot undo this.</p>
  </ConfirmModal>
</template>
