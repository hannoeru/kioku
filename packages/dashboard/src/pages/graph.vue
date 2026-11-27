<script setup lang="ts">
import type { GraphFilters } from '../lib/graph/model'
import { keepPreviousData, useQuery } from '@tanstack/vue-query'
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useApi } from '../api/client'
import { keys } from '../api/queries'
import { GRAPH_NODES_MAX, noteTypes } from '../api/types'
import GraphCanvas from '../components/graph/GraphCanvas.vue'
import GraphFiltersPanel from '../components/graph/GraphFilters.vue'
import GraphLegend from '../components/graph/GraphLegend.vue'
import QueryError from '../components/QueryError.vue'
import { useGraphTheme } from '../composables/useGraphTheme'
import { useVault } from '../composables/useVault'
import { buildView, legendOf, searchNodes } from '../lib/graph/model'
import { graphParams, graphQuery, parseGraphQuery } from '../lib/graph/query'

const api = useApi()
const route = useRoute()
const router = useRouter()
const vault = useVault()
const theme = useGraphTheme()
const canvas = useTemplateRef<InstanceType<typeof GraphCanvas>>('canvas')

const filters = computed(() => parseGraphQuery(route.query))
const params = computed(() => graphParams(filters.value))

const graph = useQuery(() => ({
  queryKey: [...keys.graph(vault.value), params.value],
  queryFn: () => api.graph(vault.value, params.value),
  placeholderData: keepPreviousData,
}))

const view = computed(() => graph.data.value && buildView(graph.data.value, {
  orphans: filters.value.orphans,
  unresolved: filters.value.unresolved,
  focus: filters.value.focus,
  depth: filters.value.depth,
}))
const legend = computed(() => legendOf(view.value?.nodes ?? [], filters.value.color, theme.value.palette, noteTypes))
const found = computed(() => searchNodes(view.value?.nodes ?? [], filters.value.q ?? ''))
const matches = computed(() => new Set(found.value.map(node => node.id)))
const selected = shallowRef<string | null>(null)
const pinned = shallowRef(0)
watch(view, () => {
  selected.value = null
})

const counts = computed(() => {
  const nodes = view.value?.nodes ?? []
  const ghosts = nodes.filter(node => node.ghost).length
  return { notes: nodes.length - ghosts, ghosts, links: view.value?.edges.length ?? 0 }
})
function plural(count: number, one: string, many: string): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}
const countText = computed(() => [
  plural(counts.value.notes, 'note', 'notes'),
  plural(counts.value.links, 'link', 'links'),
  ...(counts.value.ghosts > 0 ? [plural(counts.value.ghosts, 'unresolved link target', 'unresolved link targets')] : []),
].join(', '))
const canvasLabel = computed(() => `Graph of ${countText.value}. Use the list of notes after the graph to open a note.`)

const focusNote = computed(() => graph.data.value?.nodes.find(node => node.id === filters.value.focus))
const depthItems = [1, 2, 3].map(depth => ({ label: depth === 1 ? '1 link away' : `${depth} links away`, value: depth }))
const depth = computed({
  get: () => filters.value.depth,
  set: (value: number) => apply({ ...filters.value, depth: value }),
})

function apply(next: GraphFilters) {
  router.replace({ name: 'graph', params: { vault: vault.value }, query: graphQuery(next) })
}

function noteLink(id: string) {
  return { name: 'note', params: { vault: vault.value, id } }
}

function open(id: string) {
  if (!id.startsWith('ghost:'))
    router.push(noteLink(id))
}

function find() {
  const best = found.value[0]
  if (!best)
    return
  selected.value = best.id
  canvas.value?.center(best.id)
}

function highlight(id: string) {
  selected.value = id
  canvas.value?.center(id)
}
</script>

<template>
  <UDashboardPanel id="graph" :ui="{ body: 'p-0 sm:p-0 gap-0 sm:gap-0 overflow-hidden' }">
    <template #header>
      <UDashboardNavbar title="Graph">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #trailing>
          <UBadge v-if="view" :label="countText" variant="subtle" />
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="flex min-h-0 flex-1 max-lg:flex-col">
        <aside class="grid content-start gap-6 overflow-y-auto border-default p-4 max-lg:max-h-[45%] max-lg:border-b lg:w-72 lg:shrink-0 lg:border-e" aria-label="Graph filters">
          <div v-if="filters.focus" class="grid gap-2 rounded-sm border border-default p-3">
            <p class="text-xs text-muted">
              Local graph
            </p>
            <ULink v-if="focusNote" :to="noteLink(focusNote.id)" class="font-serif text-base text-highlighted underline-offset-4 hover:underline">
              {{ focusNote.title }}
            </ULink>
            <USelect v-model="depth" :items="depthItems" icon="i-tabler-route" aria-label="Depth" class="w-full" />
            <UButton label="Show the full graph" icon="i-tabler-chart-dots-3" color="neutral" variant="outline" block @click="apply({ ...filters, focus: undefined, depth: 1 })" />
          </div>
          <GraphFiltersPanel :filters="filters" :matches="found.length" @change="apply" @find="find" />
          <GraphLegend v-if="legend.entries.length" :entries="legend.entries" :title="filters.color === 'type' ? 'Note types' : 'Folders'" />
        </aside>

        <section class="relative min-h-80 flex-1" aria-label="Graph">
          <div v-if="graph.error.value" class="p-4">
            <QueryError :error="graph.error.value" @retry="graph.refetch()" />
          </div>
          <div v-else-if="graph.isPending.value" class="grid h-full place-items-center" role="status" aria-label="Loading the graph">
            <UIcon name="i-tabler-loader-2" class="size-6 animate-spin text-muted" />
          </div>
          <UEmpty
            v-else-if="view?.focusMissing"
            icon="i-tabler-chart-dots-3"
            title="This note is not in the graph"
            description="The filters leave it out, or it does not exist."
            :actions="[{ label: 'Show the full graph', color: 'neutral', variant: 'outline', onClick: () => apply({ ...filters, focus: undefined, depth: 1 }) }]"
            variant="naked"
            class="h-full justify-center"
          />
          <UEmpty
            v-else-if="view && view.nodes.length === 0 && graph.data.value!.nodes.length > 0"
            icon="i-tabler-chart-dots-3"
            title="No note here has links"
            description="Show the notes without links, or link notes with a line such as - relates_to [[Title]]."
            :actions="[{ label: 'Show notes without links', color: 'neutral', variant: 'outline', onClick: () => apply({ ...filters, orphans: true }) }]"
            variant="naked"
            class="h-full justify-center"
          />
          <UEmpty
            v-else-if="view && view.nodes.length === 0"
            icon="i-tabler-chart-dots-3"
            title="No notes match these filters"
            description="Change a filter, or write notes that link to each other with a line such as - relates_to [[Title]]."
            variant="naked"
            class="h-full justify-center"
          />
          <template v-else-if="view">
            <GraphCanvas
              ref="canvas"
              :view="view"
              :theme="theme"
              :color-of="legend.colorOf"
              :matches="matches"
              :focus="filters.focus ?? null"
              :selected="selected"
              :label="canvasLabel"
              @open="open"
              @pinned="pinned = $event"
            />
            <UAlert
              v-if="graph.data.value!.truncated"
              color="warning"
              variant="subtle"
              icon="i-tabler-alert-triangle"
              :title="`The graph shows the ${GRAPH_NODES_MAX.toLocaleString()} most linked notes.`"
              description="Choose a type or a folder to see the others."
              class="absolute start-3 top-3 max-w-md"
            />
            <div class="absolute end-3 top-3 flex flex-col items-end gap-2">
              <UFieldGroup orientation="vertical" class="bg-default">
                <UTooltip text="Zoom in" :content="{ side: 'left' }">
                  <UButton icon="i-tabler-plus" color="neutral" variant="outline" aria-label="Zoom in" @click="canvas?.zoomIn()" />
                </UTooltip>
                <UTooltip text="Zoom out" :content="{ side: 'left' }">
                  <UButton icon="i-tabler-minus" color="neutral" variant="outline" aria-label="Zoom out" @click="canvas?.zoomOut()" />
                </UTooltip>
                <UTooltip text="Fit the graph" :content="{ side: 'left' }">
                  <UButton icon="i-tabler-maximize" color="neutral" variant="outline" aria-label="Fit the graph" @click="canvas?.fit()" />
                </UTooltip>
              </UFieldGroup>
              <UButton
                v-if="pinned > 0"
                :label="`Release ${pinned} pinned`"
                icon="i-tabler-pinned-off"
                color="neutral"
                variant="outline"
                size="sm"
                class="bg-default"
                @click="canvas?.releasePins()"
              />
            </div>
            <nav
              aria-label="Notes in the graph"
              class="sr-only focus-within:not-sr-only focus-within:absolute focus-within:end-16 focus-within:top-3 focus-within:bottom-3 focus-within:w-72 focus-within:overflow-y-auto focus-within:rounded-sm focus-within:border focus-within:border-default focus-within:bg-default focus-within:p-2"
            >
              <ul class="grid gap-0.5 text-sm">
                <li v-for="node in view.nodes" :key="node.id">
                  <span v-if="node.ghost" class="block px-2 py-1 text-muted">{{ node.title }} (no such note yet)</span>
                  <RouterLink
                    v-else
                    :to="noteLink(node.id)"
                    class="block rounded-sm px-2 py-1 text-default hover:bg-elevated focus-visible:outline-2 focus-visible:outline-primary"
                    @focus="highlight(node.id)"
                  >
                    {{ node.title }} <span class="text-muted">({{ plural(node.degree, 'link', 'links') }})</span>
                  </RouterLink>
                </li>
              </ul>
            </nav>
          </template>
        </section>
      </div>
    </template>
  </UDashboardPanel>
</template>
