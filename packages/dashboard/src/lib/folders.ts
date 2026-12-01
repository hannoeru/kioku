import type { FolderNoteSummary, FoldersResponse } from '../api/types'

export interface FolderNode {
  kind: 'folder'
  key: string
  name: string
  path: string
  depth: number
  isCollection: boolean
  noteCount: number
  children: TreeNode[]
}

export interface NoteNode {
  kind: 'note'
  key: string
  name: string
  path: string
  depth: number
  note: FolderNoteSummary
}

export type TreeNode = FolderNode | NoteNode

interface FolderDraft {
  name: string
  path: string
  depth: number
  isCollection: boolean
  folders: Map<string, FolderDraft>
  notes: NoteNode[]
}

function compareFolderNames(a: FolderDraft, b: FolderDraft): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name)
}

function finalizeFolder(draft: FolderDraft): FolderNode {
  const childFolders = [
    ...draft.folders.values(),
  ].sort(compareFolderNames).map(finalizeFolder)
  const noteCount = draft.notes.length + childFolders.reduce((sum, child) => sum + child.noteCount, 0)
  return {
    kind: 'folder',
    key: `folder:${draft.path}`,
    name: draft.name,
    path: draft.path,
    depth: draft.depth,
    isCollection: draft.isCollection,
    noteCount,
    children: [
      ...childFolders,
      ...draft.notes,
    ],
  }
}

export function buildFolderTree(data: Pick<FoldersResponse, 'items' | 'collections'>): TreeNode[] {
  const collectionSet = new Set(data.collections)
  const rootFolders = new Map<string, FolderDraft>()
  const rootNotes: NoteNode[] = []

  for (const note of data.items) {
    const segments = note.path.split('/').filter(Boolean)
    if (segments.length <= 1) {
      rootNotes.push({
        kind: 'note',
        key: `note:${note.id}`,
        name: segments[0] ?? note.path,
        path: note.path,
        depth: 0,
        note,
      })
      continue
    }

    const folderSegments = segments.slice(0, -1)
    const fileName = segments.at(-1)!
    let map = rootFolders
    let folder: FolderDraft | undefined
    let currentPath = ''
    for (let depth = 0; depth < folderSegments.length; depth++) {
      const segment = folderSegments[depth]!
      currentPath = currentPath
        ? `${currentPath}/${segment}`
        : segment
      folder = map.get(segment)
      if (!folder) {
        folder = {
          name: segment,
          path: currentPath,
          depth,
          isCollection: depth === 0 && collectionSet.has(segment),
          folders: new Map(),
          notes: [],
        }
        map.set(segment, folder)
      }
      map = folder.folders
    }
    folder!.notes.push({
      kind: 'note',
      key: `note:${note.id}`,
      name: fileName,
      path: note.path,
      depth: folderSegments.length,
      note,
    })
  }

  return [
    ...[
      ...rootFolders.values(),
    ].sort(compareFolderNames).map(finalizeFolder),
    ...rootNotes,
  ]
}

export function ancestorFolders(path: string): string[] {
  const segments = path.split('/').filter(Boolean)
  const ancestors: string[] = []
  let current = ''
  for (let index = 0; index < segments.length - 1; index++) {
    current = current
      ? `${current}/${segments[index]!}`
      : segments[index]!
    ancestors.push(current)
  }
  return ancestors
}

export function collectAllFolderPaths(nodes: readonly TreeNode[]): string[] {
  const paths: string[] = []
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'folder') {
        paths.push(node.path)
        walk(node.children)
      }
    }
  }
  walk(nodes)
  return paths
}

export function flattenVisibleNoteIds(nodes: readonly TreeNode[], expanded: ReadonlySet<string>): string[] {
  const ids: string[] = []
  const walk = (list: readonly TreeNode[]) => {
    for (const node of list) {
      if (node.kind === 'note') {
        ids.push(node.note.id)
      }
      else if (expanded.has(node.path)) {
        walk(node.children)
      }
    }
  }
  walk(nodes)
  return ids
}
