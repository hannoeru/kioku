<script setup lang="ts">
import type { CreateTokenBody, ExpiryDays, MemoryScope } from '../api/types'
import { computed, reactive, useId } from 'vue'
import { expiryDays, memoryScopes } from '../api/types'

const props = defineProps<{ vaults: string[], busy: boolean }>()
const emit = defineEmits<{ create: [body: CreateTokenBody] }>()

const id = useId()
const draft = reactive({
  name: '',
  scopes: ['memory:read', 'memory:write'] as MemoryScope[],
  vaults: [...props.vaults],
  expires: 90 as ExpiryDays,
})

const scopeHints: Record<MemoryScope, string> = {
  'memory:read': 'Search and read notes',
  'memory:write': 'Write and edit notes',
  'memory:admin': 'Archive and delete notes',
}

const ready = computed(() => draft.name.trim().length > 0 && draft.scopes.length > 0 && draft.vaults.length > 0)

function submit() {
  if (!ready.value)
    return
  emit('create', { name: draft.name.trim(), scopes: [...draft.scopes], vaults: [...draft.vaults], expires_in_days: draft.expires })
  draft.name = ''
}
</script>

<template>
  <form class="panel p-5 grid gap-4" :aria-labelledby="`${id}-title`" @submit.prevent="submit">
    <h2 :id="`${id}-title`" class="m-0 text-lg">
      Create a token
    </h2>
    <div>
      <label class="field-label" :for="`${id}-name`">Name</label>
      <input :id="`${id}-name`" v-model="draft.name" class="field max-w-26rem" type="text" required maxlength="100" placeholder="Claude Code on my laptop" autocomplete="off">
    </div>
    <fieldset class="group">
      <legend class="field-label">
        Access
      </legend>
      <label v-for="scope in memoryScopes" :key="scope" class="choice">
        <input v-model="draft.scopes" type="checkbox" :value="scope">
        <span>{{ scope }}</span>
        <span class="hint">{{ scopeHints[scope] }}</span>
      </label>
    </fieldset>
    <fieldset class="group">
      <legend class="field-label">
        Vaults
      </legend>
      <label v-for="vault in props.vaults" :key="vault" class="choice">
        <input v-model="draft.vaults" type="checkbox" :value="vault">
        <span>{{ vault }}</span>
      </label>
    </fieldset>
    <div>
      <label class="field-label" :for="`${id}-expiry`">Expires after</label>
      <select :id="`${id}-expiry`" v-model.number="draft.expires" class="field max-w-12rem">
        <option v-for="days in expiryDays" :key="days" :value="days">
          {{ days }} days
        </option>
      </select>
    </div>
    <div>
      <button type="submit" class="btn-primary" :disabled="props.busy || !ready">
        {{ props.busy ? 'Creating…' : 'Create token' }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.group {
  display: grid;
  gap: 0.35rem;
  margin: 0;
  padding: 0;
  border: 0;
}

.group legend {
  padding: 0;
  margin-block-end: 0.25rem;
}

.choice {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.6rem;
  cursor: pointer;
}
</style>
