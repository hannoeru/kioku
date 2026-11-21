<script setup lang="ts">
import type { SessionResponse } from '../api/types'
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { useVault } from '../composables/useVault'

const props = defineProps<{ session: SessionResponse }>()

const api = useApi()
const router = useRouter()
const vault = useVault()

const vaultLinks = computed(() => [
  { name: 'notes', label: 'Notes' },
  { name: 'search', label: 'Search' },
  { name: 'audit', label: 'Audit log' },
  { name: 'drift', label: 'Drift' },
].map(link => ({ ...link, to: { name: link.name, params: { vault: vault.value } } })))

const exportUrl = computed(() => api.exportUrl(vault.value))

function switchVault(event: Event) {
  const next = (event.target as HTMLSelectElement).value
  router.push({ name: 'notes', params: { vault: next } })
}
</script>

<template>
  <nav class="nav" aria-label="Dashboard">
    <RouterLink class="brand" :to="{ name: 'notes', params: { vault } }">
      <span class="brand-mark" lang="ja">記憶</span>
      <span class="brand-name">Kioku</span>
    </RouterLink>

    <div class="vault">
      <label v-if="props.session.vaults.length > 1" class="field-label" for="vault-select">Vault</label>
      <select v-if="props.session.vaults.length > 1" id="vault-select" class="field" :value="vault" @change="switchVault">
        <option v-for="name in props.session.vaults" :key="name" :value="name">
          {{ name }}
        </option>
      </select>
      <p v-else class="hint">
        Vault <strong class="text-ink">{{ vault }}</strong>
      </p>
    </div>

    <ul class="links">
      <li v-for="link in vaultLinks" :key="link.name">
        <RouterLink class="link" :to="link.to">
          {{ link.label }}
        </RouterLink>
      </li>
      <li>
        <a class="link" :href="exportUrl" download>Export as zip</a>
      </li>
    </ul>

    <h2 class="group">
      Access
    </h2>
    <ul class="links">
      <li>
        <RouterLink class="link" :to="{ name: 'tokens' }">
          Access tokens
        </RouterLink>
      </li>
      <li>
        <RouterLink class="link" :to="{ name: 'clients' }">
          Connected apps
        </RouterLink>
      </li>
    </ul>

    <p class="who hint">
      Signed in as {{ props.session.login }}
    </p>
  </nav>
</template>

<style scoped>
.nav {
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  padding: 1.75rem 1.25rem;
  border-inline-end: 1px solid var(--rule);
  background: var(--surface);
}

.brand {
  display: flex;
  align-items: baseline;
  gap: 0.6rem;
  color: var(--ink);
  text-decoration: none;
}

.brand-mark {
  font-family: var(--serif);
  font-size: 1.9rem;
  line-height: 1;
  letter-spacing: 0.08em;
}

.brand-name {
  font-size: 0.95rem;
  color: var(--muted);
}

.links {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 0.125rem;
}

.link {
  display: block;
  padding: 0.4rem 0.6rem;
  border-radius: 0.375rem;
  color: var(--ink);
  text-decoration: none;
}

.link:hover {
  background: var(--ai-soft);
}

.link.router-link-active {
  background: var(--ai-soft);
  color: var(--ai);
  font-weight: 600;
}

.group {
  margin: 0;
  font-size: 0.85rem;
  font-weight: 600;
  color: var(--muted);
}

.who {
  margin-block-start: auto;
}

@media (max-width: 48rem) {
  .nav {
    border-inline-end: none;
    border-block-end: 1px solid var(--rule);
    padding: 1rem;
  }

  .links {
    grid-auto-flow: column;
    grid-auto-columns: max-content;
    overflow-x: auto;
  }
}
</style>
