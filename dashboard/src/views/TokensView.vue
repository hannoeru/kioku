<script setup lang="ts">
import type { CreateTokenResponse, TokenSummary } from '../api/types'
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query'
import { shallowRef, useTemplateRef } from 'vue'
import { useApi } from '../api/client'
import { keys, useSession } from '../api/queries'
import ConfirmDialog from '../components/ConfirmDialog.vue'
import CopyButton from '../components/CopyButton.vue'
import QueryError from '../components/QueryError.vue'
import TokenCreateForm from '../components/TokenCreateForm.vue'
import { formatEpochSeconds } from '../lib/format'

const api = useApi()
const queryClient = useQueryClient()
const session = useSession()
const confirm = useTemplateRef<InstanceType<typeof ConfirmDialog>>('confirm')

const tokens = useQuery({ queryKey: keys.tokens, queryFn: () => api.tokens().then(response => response.tokens) })

const created = shallowRef<CreateTokenResponse>()
const revoking = shallowRef<TokenSummary>()

const create = useMutation({
  mutationFn: api.createToken,
  onSuccess: async (result) => {
    created.value = result
    await queryClient.invalidateQueries({ queryKey: keys.tokens })
  },
})

const revoke = useMutation({
  mutationFn: (token: TokenSummary) => api.revokeToken(token.id),
  onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.tokens }),
})

function askRevoke(token: TokenSummary) {
  revoking.value = token
  confirm.value?.open()
}

function dismiss() {
  created.value = undefined
  create.reset()
}
</script>

<template>
  <section class="max-w-56rem grid gap-6" aria-labelledby="tokens-title">
    <div>
      <h1 id="tokens-title" class="page-title mt-0 mb-2">
        Access tokens
      </h1>
      <p class="hint m-0 max-w-40rem">
        A personal access token lets a headless agent or script use Kioku without signing in. Kioku stores only a hash of it.
      </p>
    </div>

    <section v-if="created" class="panel border-ai p-5" aria-labelledby="new-token-title" role="status">
      <h2 id="new-token-title" class="m-0 text-lg">
        Copy your new token now
      </h2>
      <p>
        This is the only time Kioku shows “{{ created.record.name }}”. Store it in your agent's secret store or a password manager.
      </p>
      <div class="flex flex-wrap items-center gap-3">
        <code id="new-token" class="secret">{{ created.token }}</code>
        <CopyButton :text="created.token" label="Copy the new token" />
      </div>
      <button type="button" class="btn mt-4" @click="dismiss">
        I saved the token
      </button>
    </section>

    <TokenCreateForm :vaults="session.data.value?.vaults ?? []" :busy="create.isPending.value" @create="create.mutate" />
    <QueryError v-if="create.error.value" :error="create.error.value" />

    <section aria-labelledby="token-list-title">
      <h2 id="token-list-title" class="text-lg mt-0">
        Tokens in use
      </h2>
      <QueryError v-if="tokens.error.value" :error="tokens.error.value" @retry="tokens.refetch()" />
      <QueryError v-if="revoke.error.value" :error="revoke.error.value" />
      <p v-if="tokens.isPending.value" class="hint" role="status">
        Loading tokens…
      </p>
      <p v-else-if="tokens.data.value?.length === 0" class="hint">
        No tokens yet.
      </p>
      <ul v-else-if="tokens.data.value" class="list">
        <li v-for="token in tokens.data.value" :key="token.id" class="item">
          <div>
            <p class="m-0 font-semibold">
              {{ token.name }}
            </p>
            <p class="hint m-0">
              {{ token.scopes.join(', ') }} on {{ token.vaults.join(', ') }}
            </p>
            <p class="hint m-0 tabular">
              Created {{ formatEpochSeconds(token.createdAt) }}, expires {{ formatEpochSeconds(token.expiresAt) }}
            </p>
          </div>
          <button type="button" class="btn" :aria-label="`Revoke ${token.name}`" :disabled="revoke.isPending.value" @click="askRevoke(token)">
            Revoke
          </button>
        </li>
      </ul>
    </section>

    <ConfirmDialog ref="confirm" :title="`Revoke “${revoking?.name}”?`" confirm-label="Revoke token" danger @confirm="revoking && revoke.mutate(revoking)">
      <p class="m-0">
        Any agent that uses this token loses access at once. You cannot undo this.
      </p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.secret {
  padding: 0.5rem 0.75rem;
  border-radius: 0.375rem;
  background: var(--ai-soft);
  user-select: all;
  word-break: break-all;
}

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
