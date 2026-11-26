<script setup lang="ts">
import type { VaultInfo } from '../../api/types'
import { useMutation } from '@tanstack/vue-query'
import { reactive, ref } from 'vue'
import * as z from 'zod'
import { useApi } from '../../api/client'
import { useVaults, useVaultsChanged } from '../../api/queries'
import { VAULT_DESCRIPTION_MAX } from '../../api/types'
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

const describing = ref<string>()
const description = reactive({ text: '' })
const descriptionSchema = z.object({
  text: z.string().trim().max(VAULT_DESCRIPTION_MAX, `Use at most ${VAULT_DESCRIPTION_MAX} characters.`),
})

function startDescribing(vault: VaultInfo): void {
  saveDescription.reset()
  description.text = vault.description
  describing.value = vault.name
}

const saveDescription = useMutation({
  mutationFn: ({ name, text }: { name: string, text: string }) => api.editVault(name, { description: text }),
  onSuccess: async ({ vault }) => {
    describing.value = undefined
    toast.add({ title: `Saved the description of ${vault.name}.`, color: 'success', icon: 'i-pixelarticons-check' })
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
    description="A vault is a separate memory, such as personal or work. Each client and each token can use only the vaults you give it. The default vault is ticked first on the consent page and for new tokens. Agents see the description of each vault in the instructions and in memory_status, so say what goes in the vault."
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
      <li v-for="vault in vaults.data.value" :key="vault.name" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div class="min-w-0 flex-1 text-sm">
          <p class="flex items-center gap-2 font-medium text-highlighted">
            <UIcon name="i-pixelarticons-database" class="size-4 text-muted" />
            {{ vault.name }}
            <UBadge v-if="vault.default" label="Default" color="primary" variant="subtle" size="sm" />
          </p>
          <p v-if="describing !== vault.name" class="text-default" :class="{ 'text-muted italic': vault.description === '' }">
            {{ vault.description || 'No description' }}
          </p>
          <p class="text-muted tabular">
            Created {{ formatDateTime(vault.created_at) }}
          </p>
          <UForm
            v-if="describing === vault.name"
            :schema="descriptionSchema"
            :state="description"
            class="mt-2 grid gap-2"
            :aria-label="`Description of ${vault.name}`"
            @submit="saveDescription.mutate({ name: vault.name, text: description.text })"
          >
            <UFormField label="Description" name="text" :help="`What goes in this vault, in one line of at most ${VAULT_DESCRIPTION_MAX} characters.`">
              <UInput v-model="description.text" :maxlength="VAULT_DESCRIPTION_MAX" placeholder="Work notes for the Kioku project" autocomplete="off" class="w-full" />
            </UFormField>
            <div class="flex gap-2">
              <UButton type="submit" label="Save" :loading="saveDescription.isPending.value" />
              <UButton label="Cancel" color="neutral" variant="ghost" @click="describing = undefined" />
            </div>
            <QueryError v-if="saveDescription.error.value" :error="saveDescription.error.value" />
          </UForm>
        </div>
        <UButton
          v-if="describing !== vault.name"
          label="Edit description"
          color="neutral"
          variant="ghost"
          icon="i-pixelarticons-pencil"
          :aria-label="`Edit the description of ${vault.name}`"
          @click="startDescribing(vault)"
        />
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
