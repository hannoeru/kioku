import type { NavigationMenuItem } from '@nuxt/ui'

export interface DashboardLinks {
  main: NavigationMenuItem[]
  settings: NavigationMenuItem[]
}

export const settingsLinks = [
  {
    label: 'Vaults',
    icon: 'i-lucide-database',
    to: { name: 'vaults' },
  },
  {
    label: 'Tokens',
    icon: 'i-lucide-key-round',
    to: { name: 'tokens' },
  },
  {
    label: 'Connected clients',
    icon: 'i-lucide-plug',
    to: { name: 'clients' },
  },
  {
    label: 'Export',
    icon: 'i-lucide-download',
    to: { name: 'export' },
  },
] satisfies NavigationMenuItem[]

export function dashboardLinks(vault: string, onSelect: () => void): DashboardLinks {
  const params = { vault }
  return {
    main: [
      {
        label: 'Notes',
        icon: 'i-lucide-notebook-text',
        to: { name: 'notes', params },
        onSelect,
      },
      {
        label: 'Search',
        icon: 'i-lucide-search',
        to: { name: 'search', params },
        onSelect,
      },
      {
        label: 'Activity',
        icon: 'i-lucide-activity',
        to: { name: 'activity', params },
        onSelect,
      },
      {
        label: 'Health',
        icon: 'i-lucide-heart-pulse',
        to: { name: 'health', params },
        onSelect,
      },
    ],
    settings: [
      {
        label: 'Settings',
        icon: 'i-lucide-settings',
        to: '/settings',
        type: 'trigger',
        defaultOpen: true,
        children: settingsLinks.map(link => ({ label: link.label, to: link.to, onSelect })),
      },
    ],
  }
}
