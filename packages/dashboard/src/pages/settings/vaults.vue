<script setup lang="ts">
import type { VaultInfo } from '../../api/types'
import { useMutation } from '@tanstack/vue-query'
import { reactive } from 'vue'
import * as z from 'zod'
import { useApi } from '../../api/client'
import { useVaults, useVaultsChanged } from '../../api/queries'
import QueryError from '../../components/QueryError.vue'
import { formatDateTime } from '../../lib/format'

const api = useApi()
const toast = useToast()
const vaults = useVaults()
const vaultsChanged = useVaultsChanged()

const schema = z.object({
  name: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/u, 'Use 1 to 32 lowercase letters, digits or hyphens, and start with a letter.'),
})
const draft = reactive({ name: '' })

const create = useMutation({
  mutationFn: (name: string) => api.createVault({ name }),
  onSuccess: async ({ vault }) => {
    draft.name = ''
    toast.add({ title: `Created the vault ${vault.name}.`, color: 'success', icon: 'i-pixelarticons-check' })
    await vaultsChanged()
  },
})

const setDefault = useMutation({
  mutationFn: (vault: VaultInfo) => api.setDefaultVault(vault.name),
  onSuccess: async (_result, vault) => {
    toast.add({ title: `${vault.name} is now the default vault.`, color: 'success', icon: 'i-pixelarticons-check' })
    await vaultsChanged()
  },
})
</script>

<template>
  <UPageCard
    title="Vaults"
    description="A vault is a separate memory, such as personal or work. Each client and each token can use only the vaults you give it. The default vault is ticked first on the consent page and for new tokens."
    variant="naked"
  />

  <UPageCard title="Create a vault" variant="subtle">
    <UForm :schema="schema" :state="draft" class="flex flex-wrap items-start gap-3" aria-label="Create a vault" @submit="create.mutate(draft.name)">
      <UFormField label="Name" name="name" required class="min-w-56 flex-1">
        <UInput v-model="draft.name" maxlength="32" placeholder="work" autocomplete="off" class="w-full" />
      </UFormField>
      <UButton type="submit" label="Create vault" icon="i-pixelarticons-plus" :loading="create.isPending.value" class="mt-6" />
    </UForm>
    <QueryError v-if="create.error.value" :error="create.error.value" />
  </UPageCard>

  <UPageCard title="Your vaults" variant="naked" />

  <UPageCard variant="subtle" :ui="{ container: 'p-0 sm:p-0 gap-y-0', wrapper: 'items-stretch' }">
    <div v-if="vaults.error.value || setDefault.error.value" class="grid gap-2 p-4 sm:px-6">
      <QueryError v-if="vaults.error.value" :error="vaults.error.value" @retry="vaults.refetch()" />
      <QueryError v-if="setDefault.error.value" :error="setDefault.error.value" />
    </div>
    <div v-if="vaults.isPending.value" class="grid gap-2 p-4 sm:px-6" role="status" aria-label="Loading vaults">
      <USkeleton v-for="index in 2" :key="index" class="h-12 w-full" />
    </div>
    <ul v-else-if="vaults.data.value" class="divide-y divide-default">
      <li v-for="vault in vaults.data.value" :key="vault.name" class="flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div class="min-w-0 text-sm">
          <p class="flex items-center gap-2 font-medium text-highlighted">
            <UIcon name="i-pixelarticons-database" class="size-4 text-muted" />
            {{ vault.name }}
            <UBadge v-if="vault.default" label="Default" color="primary" variant="subtle" size="sm" />
          </p>
          <p class="text-muted tabular">
            Created {{ formatDateTime(vault.created_at) }}
          </p>
        </div>
        <UButton
          v-if="!vault.default"
          label="Make default"
          color="neutral"
          variant="outline"
          :aria-label="`Make ${vault.name} the default vault`"
          :disabled="setDefault.isPending.value"
          @click="setDefault.mutate(vault)"
        />
      </li>
    </ul>
  </UPageCard>

  <p class="text-sm text-muted">
    You cannot delete a vault yet. To delete one, Kioku must first forget every note in it, and that is not built.
    Clients that you allowed before keep the vaults you gave them. A new default vault applies to new approvals and new tokens.
  </p>
</template>
