import type { QueryClient } from '@tanstack/vue-query'
import type { RouterHistory } from 'vue-router'
import type { Api } from './api/client'
import { createRouter } from 'vue-router'
import { ApiFailure } from './api/client'
import { loadSession } from './api/queries'

declare module 'vue-router' {
  interface RouteMeta {
    signIn?: boolean
  }
}

export function createDashboardRouter(api: Api, queryClient: QueryClient, history: RouterHistory) {
  const router = createRouter({
    history,
    routes: [
      {
        path: '/',
        name: 'home',
        redirect: { name: 'notes' },
      },
      {
        path: '/notes',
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
        path: '/search',
        name: 'search',
        component: () => import('./pages/search.vue'),
      },
      {
        path: '/graph',
        name: 'graph',
        component: () => import('./pages/graph.vue'),
      },
      {
        path: '/activity',
        name: 'activity',
        component: () => import('./pages/activity.vue'),
      },
      {
        path: '/health',
        name: 'health',
        component: () => import('./pages/health.vue'),
      },
      {
        path: '/settings',
        component: () => import('./pages/settings.vue'),
        children: [
          {
            path: '',
            redirect: { name: 'tokens' },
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
            path: 'backups',
            name: 'backups',
            component: () => import('./pages/settings/backups.vue'),
          },
          {
            path: 'export',
            name: 'export',
            component: () => import('./pages/settings/export.vue'),
          },
        ],
      },
      {
        path: '/authorize',
        name: 'consent',
        component: () => import('./pages/consent.vue'),
        meta: { signIn: true },
      },
      {
        path: '/recover',
        name: 'recover',
        component: () => import('./pages/recover.vue'),
        meta: { signIn: true },
      },
      {
        path: '/sign-in',
        name: 'sign-in',
        component: () => import('./pages/sign-in.vue'),
        meta: { signIn: true },
      },
      {
        path: '/sign-in-error',
        name: 'sign-in-error',
        component: () => import('./pages/sign-in-error.vue'),
        meta: { signIn: true },
      },
      {
        path: '/:rest(.*)*',
        name: 'not-found',
        component: () => import('./pages/not-found.vue'),
      },
    ],
  })

  router.beforeEach(async (to) => {
    if (to.meta.signIn)
      return true
    try {
      await loadSession(queryClient, api)
    }
    catch (error) {
      if (error instanceof ApiFailure && error.status === 401)
        return false
      throw error
    }
    return true
  })

  return router
}
