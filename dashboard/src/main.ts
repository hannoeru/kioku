import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createApp } from 'vue'
import { createWebHistory } from 'vue-router'
import { ApiFailure, apiKey, createApi, signInUrl } from './api/client'
import App from './App.vue'
import { createDashboardRouter } from './router'
import 'virtual:uno.css'
import './styles.css'

const api = createApi({
  fetch: (input, init) => fetch(input, init),
  signIn: returnTo => window.location.assign(signInUrl(returnTo)),
  currentPath: () => window.location.pathname + window.location.search,
})

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, error) => !(error instanceof ApiFailure) && count < 2,
      refetchOnWindowFocus: false,
    },
  },
})

createApp(App)
  .provide(apiKey, api)
  .use(VueQueryPlugin, { queryClient })
  .use(createDashboardRouter(api, queryClient, createWebHistory()))
  .mount('#app')
