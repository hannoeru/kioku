import type { NavigationMenuItem } from '@nuxt/ui'

export interface DashboardLinks {
  main: NavigationMenuItem[]
  settings: NavigationMenuItem[]
}

export const settingsLinks = [
  {
    label: 'Tokens',
    icon: 'i-tabler-key',
    to: { name: 'tokens' },
  },
  {
    label: 'Connected clients',
    icon: 'i-tabler-plug',
    to: { name: 'clients' },
  },
  {
    label: 'Backups',
    icon: 'i-tabler-database-export',
    to: { name: 'backups' },
  },
  {
    label: 'Export',
    icon: 'i-tabler-download',
    to: { name: 'export' },
  },
] satisfies NavigationMenuItem[]

export function dashboardLinks(onSelect: () => void): DashboardLinks {
  return {
    main: [
      {
        label: 'Notes',
        icon: 'i-tabler-notebook',
        to: { name: 'notes' },
        onSelect,
      },
      {
        label: 'Search',
        icon: 'i-tabler-search',
        to: { name: 'search' },
        onSelect,
      },
      {
        label: 'Graph',
        icon: 'i-tabler-chart-dots-3',
        to: { name: 'graph' },
        onSelect,
      },
      {
        label: 'Activity',
        icon: 'i-tabler-list-check',
        to: { name: 'activity' },
        onSelect,
      },
      {
        label: 'Health',
        icon: 'i-tabler-heart',
        to: { name: 'health' },
        onSelect,
      },
    ],
    settings: [
      {
        label: 'Settings',
        icon: 'i-tabler-settings',
        to: '/settings',
        type: 'trigger',
        defaultOpen: true,
        children: settingsLinks.map(link => ({ label: link.label, to: link.to, onSelect })),
      },
    ],
  }
}
