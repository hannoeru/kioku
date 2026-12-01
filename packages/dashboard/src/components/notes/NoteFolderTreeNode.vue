<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { TreeNode } from '../../lib/folders'
import { computed } from 'vue'

const props = defineProps<{
  node: TreeNode
  expanded: ReadonlySet<string>
  openId?: string
  noteLink: (id: string) => RouteLocationRaw
}>()

const emit = defineEmits<{
  toggle: [path: string]
}>()

const isExpanded = computed(() => props.node.kind === 'folder' && props.expanded.has(props.node.path))
const isSelected = computed(() => props.node.kind === 'note' && props.node.note.id === props.openId)
const folderLabel = computed(() => {
  if (props.node.kind !== 'folder')
    return ''
  const count = `${props.node.noteCount} ${props.node.noteCount === 1 ? 'note' : 'notes'}`
  return props.node.isCollection
    ? `${props.node.name} collection, ${count}`
    : `${props.node.name}, ${count}`
})
</script>

<template>
  <li v-if="props.node.kind === 'folder'" role="treeitem" :aria-expanded="isExpanded">
    <button
      type="button"
      :aria-label="folderLabel"
      :title="props.node.path"
      class="group flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-start text-sm transition-colors hover:bg-elevated/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      @click="emit('toggle', props.node.path)"
    >
      <UIcon
        name="i-tabler-chevron-right"
        class="size-3.5 shrink-0 text-muted transition-transform duration-150"
        :class="isExpanded && 'rotate-90'"
        aria-hidden="true"
      />
      <UIcon
        :name="props.node.isCollection ? 'i-tabler-books' : (isExpanded ? 'i-tabler-folder-open' : 'i-tabler-folder')"
        class="size-4 shrink-0"
        :class="props.node.isCollection ? 'text-primary' : 'text-muted group-hover:text-default'"
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1 truncate font-medium text-highlighted">{{ props.node.name }}</span>
      <UBadge
        v-if="props.node.isCollection"
        label="collection"
        color="primary"
        variant="subtle"
        size="xs"
        class="shrink-0"
      />
      <span class="shrink-0 text-xs text-muted tabular">{{ props.node.noteCount }}</span>
    </button>

    <ul v-if="isExpanded" role="group" class="ms-4 border-s border-default/80 ps-1.5">
      <NoteFolderTreeNode
        v-for="child in props.node.children"
        :key="child.key"
        :node="child"
        :expanded="props.expanded"
        :open-id="props.openId"
        :note-link="props.noteLink"
        @toggle="emit('toggle', $event)"
      />
    </ul>
  </li>

  <li v-else role="treeitem" :aria-selected="isSelected">
    <RouterLink
      :to="props.noteLink(props.node.note.id)"
      :aria-current="isSelected ? 'page' : undefined"
      :title="props.node.note.title"
      class="group flex items-center gap-1.5 rounded-e-sm border-s-2 px-2 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      :class="isSelected ? 'border-primary bg-primary/10 text-highlighted' : 'border-transparent text-default hover:border-primary/40 hover:bg-primary/5'"
    >
      <UIcon
        name="i-tabler-file-text"
        class="size-3.5 shrink-0"
        :class="isSelected ? 'text-primary' : 'text-muted group-hover:text-default'"
        aria-hidden="true"
      />
      <span
        class="min-w-0 flex-1 truncate"
        :class="isSelected ? 'font-semibold text-highlighted' : 'font-medium text-default group-hover:text-highlighted'"
        :lang="props.node.note.lang ?? undefined"
      >{{ props.node.note.title }}</span>
      <UIcon
        v-if="props.node.note.pinned"
        name="i-tabler-pin"
        class="size-3.5 shrink-0 text-primary"
        aria-label="Pinned"
      />
      <span
        v-if="props.node.note.status !== 'active'"
        class="shrink-0 rounded-sm px-1 text-[10px] leading-4 font-medium"
        :class="props.node.note.status === 'archived' ? 'bg-warning/15 text-warning' : 'bg-elevated text-muted'"
      >{{ props.node.note.status }}</span>
      <span class="shrink-0 rounded-sm border border-default px-1.5 text-[11px] leading-4 text-muted">{{ props.node.note.type }}</span>
    </RouterLink>
  </li>
</template>
