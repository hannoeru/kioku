import ui from '@nuxt/ui/vue-plugin'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { createApp } from 'vue'
import { createWebHistory } from 'vue-router'
import * as z from 'zod'
import { ApiFailure, apiKey, createApi, signInUrl } from './api/client'
import App from './App.vue'
import { createDashboardRouter } from './router'
import './main.css'

/** Without jitless, zod probes `new Function`, and the CSP (`script-src 'self'`) reports that probe as a violation. https://github.com/hannoeru/kioku/blob/main/packages/dashboard/public/_headers */
z.config({ jitless: true })

const api = createApi({
  fetch: (input, init) => fetch(input, init),
  signIn: returnTo => window.location.assign(signInUrl(returnTo)),
  navigate: url => window.location.assign(url),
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
  .use(ui)
  .mount('#app')
