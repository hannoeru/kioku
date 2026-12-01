<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { TreeNode } from '../../lib/folders'
import { computed, useId } from 'vue'

const props = defineProps<{
  node: TreeNode
  expanded: ReadonlySet<string>
  truncated: boolean
  openId?: string
  noteLink: (id: string) => RouteLocationRaw
}>()

const emit = defineEmits<{
  toggle: [path: string]
}>()

const groupId = useId()
const isExpanded = computed(() => props.node.kind === 'folder' && props.expanded.has(props.node.path))
const isSelected = computed(() => props.node.kind === 'note' && props.node.note.id === props.openId)
const folderLabel = computed(() => {
  if (props.node.kind !== 'folder')
    return ''
  const base = props.node.isCollection
    ? `${props.node.name} collection`
    : props.node.name
  if (props.truncated)
    return base
  return `${base}, ${props.node.noteCount} ${props.node.noteCount === 1 ? 'note' : 'notes'}`
})
</script>

<template>
  <li v-if="props.node.kind === 'folder'">
    <button
      type="button"
      :aria-expanded="isExpanded"
      :aria-controls="groupId"
      :aria-label="folderLabel"
      :title="props.node.path"
      class="group flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-start text-sm transition-colors hover:bg-elevated/70 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary max-sm:py-2.5"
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
      <span v-if="!props.truncated" class="shrink-0 text-xs text-muted tabular">{{ props.node.noteCount }}</span>
    </button>

    <ul v-if="isExpanded" :id="groupId" class="ms-4 border-s border-accented ps-1.5">
      <NoteFolderTreeNode
        v-for="child in props.node.children"
        :key="child.key"
        :node="child"
        :expanded="props.expanded"
        :truncated="props.truncated"
        :open-id="props.openId"
        :note-link="props.noteLink"
        @toggle="emit('toggle', $event)"
      />
    </ul>
  </li>

  <li v-else>
    <RouterLink
      :to="props.noteLink(props.node.note.id)"
      :aria-current="isSelected ? 'page' : undefined"
      :title="props.node.note.title"
      class="group flex items-center gap-1.5 rounded-e-sm border-s-2 px-2 py-1.5 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary max-sm:py-2.5"
      :class="isSelected ? 'border-primary bg-primary/10 text-highlighted' : 'border-transparent text-default hover:border-primary/40 hover:bg-primary/5'"
    >
      <span v-if="props.node.depth === 0" class="size-3.5 shrink-0" aria-hidden="true" />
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
      <template v-if="props.node.note.pinned">
        <UIcon
          name="i-tabler-pin"
          class="size-3.5 shrink-0 text-primary"
          aria-hidden="true"
        />
        <span class="sr-only">Pinned</span>
      </template>
      <UBadge
        v-if="props.node.note.status !== 'active'"
        :label="props.node.note.status"
        :color="props.node.note.status === 'archived' ? 'warning' : 'neutral'"
        variant="subtle"
        size="xs"
        class="shrink-0"
      />
      <span class="shrink-0 rounded-sm border border-default px-1.5 text-xs leading-4 text-muted">{{ props.node.note.type }}</span>
    </RouterLink>
  </li>
</template>
