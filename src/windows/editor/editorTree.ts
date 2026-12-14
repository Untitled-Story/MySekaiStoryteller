import type { FlatTreeNode } from './editorCatalog'
import {
  normalizeSnippetRoots,
  removeSnippetSubtrees,
  type EditorNode,
  type EditorStory
} from './editorDocument'

export type SnippetDropPlacement = 'before' | 'inside' | 'after'

export function moveSnippetSubtree(
  story: EditorStory,
  sourceId: string,
  targetId: string,
  placement: SnippetDropPlacement
): EditorStory | null {
  return moveSnippetSubtrees(story, [sourceId], targetId, placement)
}

export function moveSnippetSubtrees(
  story: EditorStory,
  sourceIds: readonly string[],
  targetId: string,
  placement: SnippetDropPlacement
): EditorStory | null {
  const sources: readonly EditorNode[] = normalizeSnippetRoots(story, sourceIds)
  if (sources.length === 0) return null

  const target: EditorNode | null = findNode(story.snippets, targetId)
  if (!target) return null
  if (placement === 'inside' && target.type !== 'Parallel') return null

  const sourceIdSet: Set<string> = new Set(sources.map((source: EditorNode): string => source.id))
  if (sourceIdSet.has(targetId)) return null

  const targetParentId: string | null =
    placement === 'inside' ? target.id : findParentId(story.snippets, target.id)

  for (const source of sources) {
    if (targetParentId === source.id || containsNode(source, targetParentId)) return null
    if (containsNode(source, targetId)) return null
  }

  let beforeId: string | null = null
  if (placement === 'before') {
    beforeId = target.id
  } else if (placement === 'after') {
    beforeId = findNextSiblingOutsideSet(story.snippets, target.id, sourceIdSet)
  }

  const withoutSources: EditorStory = removeSnippetSubtrees(story, [...sourceIdSet])
  return {
    ...story,
    snippets: insertBeforeManyInList(withoutSources.snippets, targetParentId, beforeId, sources)
  }
}

export function collectSnippetIdsInDocumentOrder(story: EditorStory): string[] {
  const ids: string[] = []
  function visit(nodes: readonly EditorNode[]): void {
    for (const node of nodes) {
      ids.push(node.id)
      if (node.type === 'Parallel') visit(node.snippets)
    }
  }
  visit(story.snippets)
  return ids
}

function findNode(nodes: readonly EditorNode[], id: string): EditorNode | null {
  for (const node of nodes) {
    if (node.id === id) return node
    if (node.type === 'Parallel') {
      const nested: EditorNode | null = findNode(node.snippets, id)
      if (nested) return nested
    }
  }
  return null
}

function findParentId(nodes: readonly EditorNode[], childId: string): string | null {
  for (const node of nodes) {
    if (node.type !== 'Parallel') continue
    if (node.snippets.some((child: EditorNode): boolean => child.id === childId)) return node.id

    const nestedParentId: string | null = findParentId(node.snippets, childId)
    if (nestedParentId) return nestedParentId
  }
  return null
}

function insertBeforeManyInList(
  nodes: readonly EditorNode[],
  parentId: string | null,
  beforeId: string | null,
  inserted: readonly EditorNode[]
): EditorNode[] {
  if (!parentId) return insertBeforeMany(nodes, beforeId, inserted)

  return nodes.map((node: EditorNode): EditorNode => {
    if (node.type !== 'Parallel') return node
    if (node.id === parentId) {
      return { ...node, snippets: insertBeforeMany(node.snippets, beforeId, inserted) }
    }
    return {
      ...node,
      snippets: insertBeforeManyInList(node.snippets, parentId, beforeId, inserted)
    }
  })
}

function insertBeforeMany(
  nodes: readonly EditorNode[],
  beforeId: string | null,
  inserted: readonly EditorNode[]
): EditorNode[] {
  if (inserted.length === 0) return [...nodes]
  if (!beforeId) return [...nodes, ...inserted]

  const index: number = nodes.findIndex((node: EditorNode): boolean => node.id === beforeId)
  if (index < 0) return [...nodes, ...inserted]
  return [...nodes.slice(0, index), ...inserted, ...nodes.slice(index)]
}

function findNextSiblingOutsideSet(
  nodes: readonly EditorNode[],
  id: string,
  excludedIds: ReadonlySet<string>
): string | null {
  const result: string | null | undefined = findNextSiblingOutsideSetOrMissing(
    nodes,
    id,
    excludedIds
  )
  return result ?? null
}

function findNextSiblingOutsideSetOrMissing(
  nodes: readonly EditorNode[],
  id: string,
  excludedIds: ReadonlySet<string>
): string | null | undefined {
  const index: number = nodes.findIndex((node: EditorNode): boolean => node.id === id)
  if (index >= 0) {
    for (let cursor: number = index + 1; cursor < nodes.length; cursor += 1) {
      const candidateId: string = nodes[cursor].id
      if (!excludedIds.has(candidateId)) return candidateId
    }
    return null
  }

  for (const node of nodes) {
    if (node.type !== 'Parallel') continue
    const nested: string | null | undefined = findNextSiblingOutsideSetOrMissing(
      node.snippets,
      id,
      excludedIds
    )
    if (nested !== undefined) return nested
  }
  return undefined
}

function containsNode(node: EditorNode, id: string | null): boolean {
  if (!id || node.type !== 'Parallel') return false
  return node.snippets.some(
    (child: EditorNode): boolean => child.id === id || containsNode(child, id)
  )
}

export type StoryMoveTarget = {
  nodeId: string
  placement: SnippetDropPlacement
}

export type StoryContextMoves = {
  up: StoryMoveTarget | null
  down: StoryMoveTarget | null
  indent: StoryMoveTarget | null
  outdent: StoryMoveTarget | null
}

const NO_SELECTION: ReadonlySet<string> = new Set<string>()

/**
 * The moves a snippet's menu offers. When the snippet belongs to the selection, the whole selection
 * moves together, so the neighbours are the nearest snippets outside it.
 */
export function resolveContextMoves(
  nodes: readonly FlatTreeNode[],
  source: FlatTreeNode,
  selectedIds: ReadonlySet<string> = NO_SELECTION
): StoryContextMoves {
  const siblingIndex: number | undefined = source.path.at(-1)
  const parentPath: readonly number[] = source.path.slice(0, -1)
  if (siblingIndex === undefined) {
    return { up: null, down: null, indent: null, outdent: null }
  }

  const moving: ReadonlySet<string> = selectedIds.has(source.node.id) ? selectedIds : NO_SELECTION
  // Inside a selected Parallel snippet the row travels with it; moving it alone is not offered.
  if (moving !== NO_SELECTION && hasSelectedAncestor(nodes, source, selectedIds)) {
    return { up: null, down: null, indent: null, outdent: null }
  }
  const previousSibling: FlatTreeNode | undefined = findSiblingOutside(
    nodes,
    parentPath,
    siblingIndex,
    -1,
    moving
  )
  const nextSibling: FlatTreeNode | undefined = findSiblingOutside(
    nodes,
    parentPath,
    siblingIndex,
    1,
    moving
  )
  const parent: FlatTreeNode | undefined =
    parentPath.length > 0 ? findTreeNodeAtPath(nodes, parentPath) : undefined

  return {
    up: previousSibling ? { nodeId: previousSibling.node.id, placement: 'before' } : null,
    down: nextSibling ? { nodeId: nextSibling.node.id, placement: 'after' } : null,
    indent:
      previousSibling?.node.type === 'Parallel'
        ? { nodeId: previousSibling.node.id, placement: 'inside' }
        : null,
    outdent:
      parent?.node.type === 'Parallel' ? { nodeId: parent.node.id, placement: 'after' } : null
  }
}

function hasSelectedAncestor(
  nodes: readonly FlatTreeNode[],
  source: FlatTreeNode,
  selectedIds: ReadonlySet<string>
): boolean {
  for (let depth: number = 1; depth < source.path.length; depth += 1) {
    const ancestor: FlatTreeNode | undefined = findTreeNodeAtPath(
      nodes,
      source.path.slice(0, depth)
    )
    if (ancestor && selectedIds.has(ancestor.node.id)) return true
  }
  return false
}

function findSiblingOutside(
  nodes: readonly FlatTreeNode[],
  parentPath: readonly number[],
  startIndex: number,
  direction: -1 | 1,
  excludedIds: ReadonlySet<string>
): FlatTreeNode | undefined {
  for (let index: number = startIndex + direction; index >= 0; index += direction) {
    const candidate: FlatTreeNode | undefined = findTreeNodeAtPath(nodes, [...parentPath, index])
    if (!candidate) return undefined
    if (!excludedIds.has(candidate.node.id)) return candidate
  }
  return undefined
}

/** The snippets a drag moves: the whole selection when the dragged one is part of it, else just it. */
export function dragSourceIds(
  selectedIds: ReadonlySet<string>,
  draggedId: string
): ReadonlySet<string> {
  return selectedIds.has(draggedId) ? selectedIds : new Set<string>([draggedId])
}

/** Whether dropping the sources on `target` would put a snippet into itself or one of its own. */
export function isInvalidBatchDropTarget(
  target: FlatTreeNode,
  nodes: readonly FlatTreeNode[],
  sourceIds: ReadonlySet<string>
): boolean {
  if (sourceIds.has(target.node.id)) return true
  return nodes.some(
    (candidate: FlatTreeNode): boolean =>
      sourceIds.has(candidate.node.id) && isPathDescendant(target.path, candidate.path)
  )
}

export function isPathDescendant(
  path: readonly number[],
  ancestorPath: readonly number[]
): boolean {
  return (
    path.length > ancestorPath.length &&
    ancestorPath.every((index: number, depth: number): boolean => path[depth] === index)
  )
}

const nodesByPathCache = new WeakMap<readonly FlatTreeNode[], Map<string, FlatTreeNode>>()

/** Looks a node up by its path. The index is built once per `nodes` array, so a render that resolves every row stays linear. */
function findTreeNodeAtPath(
  nodes: readonly FlatTreeNode[],
  path: readonly number[]
): FlatTreeNode | undefined {
  let index: Map<string, FlatTreeNode> | undefined = nodesByPathCache.get(nodes)
  if (!index) {
    index = new Map<string, FlatTreeNode>()
    for (const candidate of nodes) {
      const key: string = candidate.path.join('.')
      if (!index.has(key)) index.set(key, candidate)
    }
    nodesByPathCache.set(nodes, index)
  }
  return index.get(path.join('.'))
}
