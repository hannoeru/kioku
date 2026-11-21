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
        component: () => import('./views/NotFoundView.vue'),
      },
      {
        path: '/vaults/:vault/notes',
        name: 'notes',
        component: () => import('./views/NotesView.vue'),
      },
      {
        path: '/vaults/:vault/search',
        name: 'search',
        component: () => import('./views/SearchView.vue'),
      },
      {
        path: '/vaults/:vault/notes/:id',
        component: () => import('./views/NoteLayout.vue'),
        children: [
          {
            path: '',
            name: 'note',
            component: () => import('./views/NoteReadView.vue'),
          },
          {
            path: 'edit',
            name: 'note-edit',
            component: () => import('./views/NoteEditView.vue'),
          },
          {
            path: 'history',
            name: 'note-history',
            component: () => import('./views/NoteHistoryView.vue'),
          },
          {
            path: 'forget',
            name: 'note-forget',
            component: () => import('./views/NoteForgetView.vue'),
          },
        ],
      },
      {
        path: '/vaults/:vault/deleted',
        name: 'deleted',
        component: () => import('./views/NoteDeletedView.vue'),
      },
      {
        path: '/vaults/:vault/audit',
        name: 'audit',
        component: () => import('./views/AuditView.vue'),
      },
      {
        path: '/vaults/:vault/drift',
        name: 'drift',
        component: () => import('./views/DriftView.vue'),
      },
      {
        path: '/settings/tokens',
        name: 'tokens',
        component: () => import('./views/TokensView.vue'),
      },
      {
        path: '/settings/clients',
        name: 'clients',
        component: () => import('./views/ClientsView.vue'),
      },
      {
        path: '/:rest(.*)*',
        name: 'not-found',
        component: () => import('./views/NotFoundView.vue'),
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
