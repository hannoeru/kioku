import type { NavigationMenuItem } from '@nuxt/ui'

export interface DashboardLinks {
  main: NavigationMenuItem[]
  settings: NavigationMenuItem[]
}

export function settingsLinks(vault: string) {
  return [
    {
      label: 'Vaults',
      icon: 'i-pixelarticons-database',
      to: { name: 'vaults' },
    },
    {
      label: 'Tokens',
      icon: 'i-pixelarticons-key',
      to: { name: 'tokens' },
    },
    {
      label: 'Connected clients',
      icon: 'i-pixelarticons-plug',
      to: { name: 'clients' },
    },
    {
      label: 'Git sync',
      icon: 'i-pixelarticons-git-branch',
      to: {
        name: 'sync',
        query: { vault },
      },
    },
    {
      label: 'Export',
      icon: 'i-pixelarticons-download',
      to: { name: 'export' },
    },
  ] satisfies NavigationMenuItem[]
}

export function dashboardLinks(vault: string, onSelect: () => void): DashboardLinks {
  const params = { vault }
  return {
    main: [
      {
        label: 'Notes',
        icon: 'i-pixelarticons-notebook',
        to: { name: 'notes', params },
        onSelect,
      },
      {
        label: 'Search',
        icon: 'i-pixelarticons-search',
        to: { name: 'search', params },
        onSelect,
      },
      {
        label: 'Activity',
        icon: 'i-pixelarticons-checklist',
        to: { name: 'activity', params },
        onSelect,
      },
      {
        label: 'Health',
        icon: 'i-pixelarticons-heart',
        to: { name: 'health', params },
        onSelect,
      },
    ],
    settings: [
      {
        label: 'Settings',
        icon: 'i-pixelarticons-settings-cog',
        to: '/settings',
        type: 'trigger',
        defaultOpen: true,
        children: settingsLinks(vault).map(link => ({ label: link.label, to: link.to, onSelect })),
      },
    ],
  }
}
