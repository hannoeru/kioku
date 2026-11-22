<script setup lang="ts">
import type { CreateTokenBody, VaultInfo } from '../../api/types'
import { reactive } from 'vue'
import * as z from 'zod'
import { expiryDays, memoryScopes } from '../../api/types'

const props = defineProps<{ vaults: VaultInfo[], busy: boolean }>()
const emit = defineEmits<{ create: [body: CreateTokenBody] }>()

const schema = z.object({
  name: z.string().trim().min(1, 'Give the token a name.').max(100),
  scopes: z.array(z.enum(memoryScopes)).min(1, 'Choose at least one access level.'),
  vaults: z.array(z.string()).min(1, 'Choose at least one vault.'),
  expires: z.union(expiryDays.map(days => z.literal(days))),
})
type Draft = z.output<typeof schema>

const draft = reactive<Draft>({
  name: '',
  scopes: ['memory:read', 'memory:write'],
  vaults: props.vaults.filter(vault => vault.default).map(vault => vault.name),
  expires: 90,
})

const scopeItems = [
  { value: 'memory:read', label: 'memory:read', description: 'Search and read notes' },
  { value: 'memory:write', label: 'memory:write', description: 'Write and edit notes' },
  { value: 'memory:admin', label: 'memory:admin', description: 'Archive and delete notes' },
] satisfies { value: (typeof memoryScopes)[number], label: string, description: string }[]
const vaultItems = props.vaults.map(vault => ({ value: vault.name, label: vault.default ? `${vault.name} (default)` : vault.name }))
const expiryItems = expiryDays.map(days => ({ value: days, label: `${days} days` }))

function submit() {
  emit('create', { name: draft.name.trim(), scopes: [...draft.scopes], vaults: [...draft.vaults], expires_in_days: draft.expires })
  draft.name = ''
}
</script>

<template>
  <UForm :schema="schema" :state="draft" class="grid gap-5" aria-label="Create a token" @submit="submit">
    <UFormField label="Name" name="name" required>
      <UInput v-model="draft.name" maxlength="100" placeholder="Claude Code on my laptop" autocomplete="off" class="w-full max-w-md" />
    </UFormField>
    <UFormField label="Access" name="scopes">
      <UCheckboxGroup v-model="draft.scopes" :items="scopeItems" />
    </UFormField>
    <UFormField label="Vaults" name="vaults">
      <UCheckboxGroup v-model="draft.vaults" :items="vaultItems" />
    </UFormField>
    <UFormField label="Expires after" name="expires">
      <USelect v-model="draft.expires" :items="expiryItems" class="w-40" />
    </UFormField>
    <div>
      <UButton type="submit" label="Create token" icon="i-pixelarticons-key" :loading="props.busy" />
    </div>
  </UForm>
</template>
