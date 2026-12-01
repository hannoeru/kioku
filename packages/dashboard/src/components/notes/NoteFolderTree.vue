<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { TreeNode } from '../../lib/folders'
import { computed } from 'vue'
import { FOLDERS_NOTES_MAX } from '../../api/types'
import { collectAllFolderPaths } from '../../lib/folders'
import NoteFolderTreeNode from './NoteFolderTreeNode.vue'

const props = defineProps<{
  nodes: readonly TreeNode[]
  expanded: ReadonlySet<string>
  total: number
  shown: number
  truncated: boolean
  openId?: string
  noteLink: (id: string) => RouteLocationRaw
}>()

const emit = defineEmits<{
  toggle: [path: string]
  expandAll: []
  collapseAll: []
}>()

const allFolderPaths = computed(() => collectAllFolderPaths(props.nodes))
const folderCount = computed(() => allFolderPaths.value.length)
const allExpanded = computed(() => folderCount.value > 0 && allFolderPaths.value.every(path => props.expanded.has(path)))
const noneExpanded = computed(() => allFolderPaths.value.every(path => !props.expanded.has(path)))
</script>

<template>
  <div>
    <div v-if="props.truncated" class="px-3 pt-3 sm:px-4">
      <UAlert
        color="warning"
        variant="subtle"
        icon="i-tabler-alert-triangle"
        :title="`Showing the first ${FOLDERS_NOTES_MAX.toLocaleString()} of ${props.total.toLocaleString()} notes.`"
        description="Filter by type or folder to see the rest."
      />
    </div>

    <div
      v-if="folderCount > 0"
      class="flex items-center justify-between gap-2 border-b border-default bg-muted/30 px-3 py-1.5 sm:px-4"
    >
      <p class="min-w-0 truncate text-xs text-muted tabular">
        <template v-if="props.truncated">
          First {{ props.shown.toLocaleString() }} of {{ props.total.toLocaleString() }} notes
        </template>
        <template v-else>
          {{ folderCount.toLocaleString() }} {{ folderCount === 1 ? 'folder' : 'folders' }} · {{ props.shown.toLocaleString() }} {{ props.shown === 1 ? 'note' : 'notes' }}
        </template>
      </p>
      <div class="flex shrink-0 items-center gap-0.5">
        <UTooltip text="Expand all folders">
          <UButton
            icon="i-tabler-chevrons-down"
            color="neutral"
            variant="ghost"
            size="sm"
            aria-label="Expand all folders"
            :disabled="allExpanded"
            @click="emit('expandAll')"
          />
        </UTooltip>
        <UTooltip text="Collapse all folders">
          <UButton
            icon="i-tabler-chevrons-up"
            color="neutral"
            variant="ghost"
            size="sm"
            aria-label="Collapse all folders"
            :disabled="noneExpanded"
            @click="emit('collapseAll')"
          />
        </UTooltip>
      </div>
    </div>

    <ul aria-label="Notes by folder" class="px-1.5 py-1.5">
      <NoteFolderTreeNode
        v-for="node in props.nodes"
        :key="node.key"
        :node="node"
        :expanded="props.expanded"
        :truncated="props.truncated"
        :open-id="props.openId"
        :note-link="props.noteLink"
        @toggle="emit('toggle', $event)"
      />
    </ul>
  </div>
</template>
