import type { VueWrapper } from '@vue/test-utils'
import ui from '@nuxt/ui/vue-plugin'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory } from 'vue-router'
import { ApiFailure, apiKey, createApi } from '../src/api/client'
import App from '../src/App.vue'
import { createDashboardRouter } from '../src/router'
import { session } from './fixtures'

export interface Recorded {
  method: string
  path: string
  query: URLSearchParams
  headers: Headers
  body: unknown
}

type Reply = unknown | ((request: Recorded) => unknown)

export interface Route {
  status?: number
  reply: Reply
}

export class FakeServer {
  readonly calls: Recorded[] = []
  private readonly routes = new Map<string, Route[]>()

  constructor({ signedIn = true } = {}) {
    if (signedIn)
      this.on('GET /api/v1/session', session)
    else
      this.on('GET /api/v1/session', { error: 'unauthorized', message: 'Sign in first.' }, 401)
  }

  on(key: string, reply: Reply, status = 200): this {
    this.routes.set(key, [
      ...(this.routes.get(key) ?? []),
      { status, reply },
    ])
    return this
  }

  callsTo(key: string): Recorded[] {
    return this.calls.filter(call => `${call.method} ${call.path}` === key)
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost')
    const request: Recorded = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string'
        ? JSON.parse(init.body)
        : undefined,
    }
    this.calls.push(request)
    const key = `${request.method} ${request.path}`
    const queue = this.routes.get(key)
    if (!queue?.length)
      return Response.json({ error: 'not_found', message: `no fake route for ${key}` }, { status: 404 })
    const route = queue.length > 1
      ? queue.shift()!
      : queue[0]!
    const body = typeof route.reply === 'function'
      ? (route.reply as (request: Recorded) => unknown)(request)
      : route.reply
    return route.status === 204
      ? new Response(null, { status: 204 })
      : Response.json(body, { status: route.status })
  }
}

export interface Mounted {
  wrapper: VueWrapper
  signIns: string[]
  navigations: string[]
  router: ReturnType<typeof createDashboardRouter>
}

export async function mountApp(url: string, server: FakeServer): Promise<Mounted> {
  const signIns: string[] = []
  const navigations: string[] = []
  const history = createMemoryHistory()
  const api = createApi({
    fetch: server.fetch,
    signIn: returnTo => signIns.push(returnTo),
    navigate: url => navigations.push(url),
    currentPath: () => url,
  })
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) => !(error instanceof ApiFailure) && count < 1,
      },
    },
  })
  history.replace(url)
  const router = createDashboardRouter(api, queryClient, history)
  const wrapper = mount(App, {
    attachTo: document.body,
    global: {
      plugins: [
        router,
        [
          VueQueryPlugin,
          { queryClient },
        ],
        ui,
      ],
      provide: { [apiKey as symbol]: api },
    },
  })
  await router.isReady().catch(() => {})
  await settle()
  return {
    wrapper,
    signIns,
    navigations,
    router,
  }
}

export async function settle(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await flushPromises()
    await new Promise(resolve => setTimeout(resolve, 0))
  }
}

export function button(name: string | RegExp, root: ParentNode = document.body): HTMLButtonElement {
  const found = [
    ...root.querySelectorAll('button'),
  ].find(candidate => typeof name === 'string'
    ? candidate.textContent?.trim() === name
    : name.test(candidate.textContent ?? ''))
  if (!found)
    throw new Error(`no button ${String(name)} in:\n${document.body.textContent}`)
  return found
}

export function dialog(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('[role="dialog"]')
  if (!found)
    throw new Error(`no dialog in:\n${document.body.textContent}`)
  return found
}

export function pageText(): string {
  return document.body.textContent ?? ''
}
