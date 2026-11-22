import type { QueryClient } from '@tanstack/vue-query'
import type { RouterHistory } from 'vue-router'
import type { Api } from './api/client'
import { createRouter } from 'vue-router'
import { ApiFailure } from './api/client'
import { loadSession } from './api/queries'

export function createDashboardRouter(api: Api, queryClient: QueryClient, history: RouterHistory) {
  const router = createRouter({
    history,
    routes: [
      {
        path: '/',
        name: 'home',
        component: () => import('./pages/not-found.vue'),
      },
      {
        path: '/vaults/:vault/notes',
        component: () => import('./pages/notes.vue'),
        children: [
          {
            path: '',
            name: 'notes',
            component: () => import('./pages/notes/index.vue'),
          },
          {
            path: ':id',
            component: () => import('./pages/note.vue'),
            children: [
              {
                path: '',
                name: 'note',
                component: () => import('./pages/note/read.vue'),
              },
              {
                path: 'edit',
                name: 'note-edit',
                component: () => import('./pages/note/edit.vue'),
              },
              {
                path: 'history',
                name: 'note-history',
                component: () => import('./pages/note/history.vue'),
              },
            ],
          },
        ],
      },
      {
        path: '/vaults/:vault/search',
        name: 'search',
        component: () => import('./pages/search.vue'),
      },
      {
        path: '/vaults/:vault/activity',
        name: 'activity',
        component: () => import('./pages/activity.vue'),
      },
      {
        path: '/vaults/:vault/health',
        name: 'health',
        component: () => import('./pages/health.vue'),
      },
      {
        path: '/settings',
        component: () => import('./pages/settings.vue'),
        children: [
          {
            path: '',
            redirect: { name: 'vaults' },
          },
          {
            path: 'vaults',
            name: 'vaults',
            component: () => import('./pages/settings/vaults.vue'),
          },
          {
            path: 'tokens',
            name: 'tokens',
            component: () => import('./pages/settings/tokens.vue'),
          },
          {
            path: 'clients',
            name: 'clients',
            component: () => import('./pages/settings/clients.vue'),
          },
          {
            path: 'sync',
            name: 'sync',
            component: () => import('./pages/settings/sync.vue'),
          },
          {
            path: 'export',
            name: 'export',
            component: () => import('./pages/settings/export.vue'),
          },
        ],
      },
      {
        path: '/:rest(.*)*',
        name: 'not-found',
        component: () => import('./pages/not-found.vue'),
      },
    ],
  })

  router.beforeEach(async (to) => {
    let session
    try {
      session = await loadSession(queryClient, api)
    }
    catch (error) {
      if (error instanceof ApiFailure && error.status === 401)
        return false
      throw error
    }
    const [first] = session.vaults
    if (to.name === 'home' && first) {
      return {
        name: 'notes',
        params: { vault: first },
      }
    }
    const vault = to.params.vault
    if (typeof vault === 'string' && !session.vaults.includes(vault)) {
      return {
        name: 'not-found',
        params: {
          rest: to.path.slice(1).split('/'),
        },
      }
    }
    return true
  })

  return router
}
