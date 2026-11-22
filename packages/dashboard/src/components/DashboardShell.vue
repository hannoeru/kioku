<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { SessionResponse } from '../api/types'
import { useMutation } from '@tanstack/vue-query'
import { computed, shallowRef } from 'vue'
import { useApi } from '../api/client'
import { useVault } from '../composables/useVault'
import { dashboardLinks } from '../navigation'
import NoteSearchPalette from './notes/NoteSearchPalette.vue'
import SyncIndicator from './SyncIndicator.vue'
import VaultMenu from './VaultMenu.vue'

const props = defineProps<{ session: SessionResponse }>()

const vault = useVault()
const open = shallowRef(false)
const links = computed(() => dashboardLinks(vault.value, () => {
  open.value = false
}))

const api = useApi()
const toast = useToast()
const signOut = useMutation({
  mutationFn: api.signOut,
  onError: (error) => {
    toast.add({ title: 'Kioku could not sign you out.', description: error.message, color: 'error', icon: 'i-pixelarticons-warning-box' })
  },
})
const userItems: DropdownMenuItem[] = [
  { label: 'Sign out', icon: 'i-pixelarticons-logout', onSelect: () => signOut.mutate() },
]
</script>

<template>
  <a href="#main" class="sr-only focus:not-sr-only focus:fixed focus:start-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-inverted">Skip to content</a>
  <UDashboardGroup unit="rem" storage="local">
    <UDashboardSidebar
      id="default"
      v-model:open="open"
      collapsible
      resizable
      class="bg-elevated/25"
      :ui="{ footer: 'lg:border-t lg:border-default flex-col items-stretch gap-1' }"
    >
      <template #header="{ collapsed }">
        <RouterLink
          :to="{ name: 'notes', params: { vault } }"
          class="flex min-w-0 items-center gap-2.5 rounded-md focus-visible:outline-2 focus-visible:outline-primary"
          :class="collapsed ? 'mx-auto' : 'px-1.5'"
          aria-label="Kioku, open notes"
        >
          <span aria-hidden="true" class="shrink-0 text-2xl leading-none">🧠</span>
          <span v-if="!collapsed" class="flex min-w-0 items-baseline gap-2">
            <span class="font-semibold text-highlighted">Kioku</span>
            <span class="truncate text-sm text-muted" lang="ja">記憶</span>
          </span>
        </RouterLink>
      </template>

      <template #default="{ collapsed }">
        <UDashboardSearchButton :collapsed="collapsed" label="Search notes…" class="bg-transparent ring-default" />

        <UNavigationMenu
          :collapsed="collapsed"
          :items="links.main"
          orientation="vertical"
          tooltip
          popover
          aria-label="Vault"
        />

        <UNavigationMenu
          :collapsed="collapsed"
          :items="links.settings"
          orientation="vertical"
          tooltip
          popover
          class="mt-auto"
          aria-label="Settings"
        />
      </template>

      <template #footer="{ collapsed }">
        <div class="flex items-center gap-1" :class="collapsed && 'flex-col'">
          <div class="min-w-0 flex-1" :class="collapsed && 'w-full'">
            <VaultMenu :vaults="props.session.vaults" :collapsed="collapsed" />
          </div>
          <SyncIndicator />
        </div>
        <div class="flex items-center gap-1" :class="collapsed && 'flex-col'">
          <UDropdownMenu :items="userItems" :content="{ align: 'center', collisionPadding: 12 }" :ui="{ content: 'w-48' }">
            <UButton
              color="neutral"
              variant="ghost"
              block
              :square="collapsed"
              :loading="signOut.isPending.value"
              class="min-w-0 flex-1 justify-start px-1.5 py-1 text-start data-[state=open]:bg-elevated"
              :aria-label="`Signed in as ${props.session.login}. Account menu`"
            >
              <UUser
                :name="collapsed ? undefined : props.session.login"
                :description="collapsed ? undefined : 'Signed in with GitHub'"
                :avatar="{ alt: props.session.login, size: 'sm' }"
                size="sm"
                class="min-w-0"
              />
            </UButton>
          </UDropdownMenu>
          <UColorModeButton />
        </div>
      </template>
    </UDashboardSidebar>

    <NoteSearchPalette :links="links" />

    <main id="main" tabindex="-1" class="flex min-w-0 flex-1 focus:outline-none">
      <RouterView />
    </main>
  </UDashboardGroup>
</template>
