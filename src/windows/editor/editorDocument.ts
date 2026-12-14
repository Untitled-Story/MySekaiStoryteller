import {
  createStorySnippetId,
  getBuiltinSnippetDefinition,
  normalizeStoryIds,
  type IdentifiedSnippetData,
  type IdentifiedStoryData,
  type StoryAssetKind,
  type StoryData,
  type StoryInput
} from '@/story'
import type { ProjectAssets } from '@/project/assets'

export type EditorNode = IdentifiedSnippetData
export type EditorStory = IdentifiedStoryData
export type AddableSnippetType = EditorNode['type']

export type DocumentHistory = {
  past: readonly EditorStory[]
  present: EditorStory
  future: readonly EditorStory[]
  saved: EditorStory
  activeMergeKey: string | null
}

export type HistoryAction =
  | { type: 'load'; story: EditorStory }
  | { type: 'commit'; story: EditorStory; mergeKey?: string }
  | { type: 'flush-merge' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'save'; story: EditorStory }

export type InsertSnippetResult = {
  story: EditorStory
  insertedId: string
}

export type DuplicateSnippetResult = {
  story: EditorStory
  duplicatedId: string
}

export type StoryAssetReference = {
  snippetId: string
  snippetType: EditorNode['type']
}

export type EditorAppliedEffect = Extract<EditorNode, { type: 'ApplyEffect' }>

const MAX_HISTORY_ENTRIES: number = 80

export function createDocumentHistory(story: StoryInput | StoryData): DocumentHistory {
  const document: EditorStory = normalizeStoryIds(story)
  return {
    past: [],
    present: document,
    future: [],
    saved: document,
    activeMergeKey: null
  }
}

export function editorHistoryReducer(
  state: DocumentHistory,
  action: HistoryAction
): DocumentHistory {
  switch (action.type) {
    case 'load':
      return {
        past: [],
        present: action.story,
        future: [],
        saved: action.story,
        activeMergeKey: null
      }
    case 'commit': {
      if (storiesEqual(state.present, action.story)) return state

      const canMerge: boolean = Boolean(action.mergeKey) && state.activeMergeKey === action.mergeKey
      const past: readonly EditorStory[] = canMerge
        ? state.past
        : [...state.past, state.present].slice(-MAX_HISTORY_ENTRIES)

      return {
        ...state,
        past,
        present: action.story,
        future: [],
        activeMergeKey: action.mergeKey ?? null
      }
    }
    case 'flush-merge':
      return state.activeMergeKey ? { ...state, activeMergeKey: null } : state
    case 'undo': {
      const previous: EditorStory | undefined = state.past.at(-1)
      if (!previous) return state

      return {
        ...state,
        past: state.past.slice(0, -1),
        present: previous,
        future: [state.present, ...state.future],
        activeMergeKey: null
      }
    }
    case 'redo': {
      const next: EditorStory | undefined = state.future.at(0)
      if (!next) return state

      return {
        ...state,
        past: [...state.past, state.present].slice(-MAX_HISTORY_ENTRIES),
        present: next,
        future: state.future.slice(1),
        activeMergeKey: null
      }
    }
    case 'save':
      return {
        ...state,
        saved: action.story
      }
  }
}

const storyComparisonCache = new WeakMap<EditorStory, WeakMap<EditorStory, boolean>>()

/**
 * Compares two stories by content. Stories are replaced rather than edited in place, so the answer for a pair
 * of story objects never changes and is remembered: the editor asks about the same pair on every render.
 */
export function storiesEqual(left: EditorStory, right: EditorStory): boolean {
  if (left === right) return true

  let cachedForLeft: WeakMap<EditorStory, boolean> | undefined = storyComparisonCache.get(left)
  if (!cachedForLeft) {
    cachedForLeft = new WeakMap<EditorStory, boolean>()
    storyComparisonCache.set(left, cachedForLeft)
  }
  const cached: boolean | undefined = cachedForLeft.get(right)
  if (cached !== undefined) return cached

  const equal: boolean = JSON.stringify(left) === JSON.stringify(right)
  cachedForLeft.set(right, equal)
  return equal
}

export function findEditorNode(story: EditorStory, id: string | null): EditorNode | null {
  if (!id) return null

  return findNodeInList(story.snippets, id)
}

export function findEditorNodePath(
  story: EditorStory,
  id: string | null
): readonly number[] | null {
  if (!id) return null
  return findNodePathInList(story.snippets, id, [])
}

export function insertNewSnippet(
  story: EditorStory,
  type: AddableSnippetType,
  selectedId: string | null,
  assets: ProjectAssets
): InsertSnippetResult {
  const selected: EditorNode | null = findEditorNode(story, selectedId)
  const insertedId: string = createStorySnippetId()
  const inserted: EditorNode = getBuiltinSnippetDefinition(type).create(
    insertedId,
    assets
  ) as EditorNode
  const parentId: string | null =
    selected?.type === 'Parallel' ? selected.id : findParentId(story.snippets, selectedId)
  const afterId: string | null = selected?.type === 'Parallel' ? null : (selected?.id ?? null)

  let nextStory: EditorStory = {
    ...story,
    snippets: insertIntoList(story.snippets, parentId, afterId, inserted)
  }

  if (inserted.type === 'RemoveEffect') {
    const previousEffect: EditorAppliedEffect | undefined = findAppliedEffectsBeforeNode(
      nextStory,
      insertedId
    ).at(-1)
    if (previousEffect) {
      nextStory = updateSnippetValue(
        nextStory,
        insertedId,
        ['data', 'effectId'],
        previousEffect.data.effectId
      )
    }
  }

  return { story: nextStory, insertedId }
}

export function findAppliedEffectsBeforeNode(
  story: EditorStory,
  nodeId: string
): EditorAppliedEffect[] {
  const activeEffects: Map<string, EditorAppliedEffect> = new Map()
  const nodes: EditorNode[] = []
  visitNodes(story.snippets, (node: EditorNode): void => {
    nodes.push(node)
  })

  for (const node of nodes) {
    if (node.id === nodeId) break
    if (node.type === 'ApplyEffect') {
      activeEffects.delete(node.data.effectId)
      activeEffects.set(node.data.effectId, node)
    } else if (node.type === 'RemoveEffect') {
      activeEffects.delete(node.data.effectId)
    }
  }

  return [...activeEffects.values()]
}

export function duplicateSnippetSubtree(
  story: EditorStory,
  selectedId: string
): DuplicateSnippetResult | null {
  const selected: EditorNode | null = findEditorNode(story, selectedId)
  if (!selected) return null

  const duplicated: EditorNode = cloneNodeWithNewIds(selected)
  const parentId: string | null = findParentId(story.snippets, selectedId)

  return {
    story: {
      ...story,
      snippets: insertIntoList(story.snippets, parentId, selectedId, duplicated)
    },
    duplicatedId: duplicated.id
  }
}

export type DuplicateSnippetsResult = {
  story: EditorStory
  duplicatedIds: readonly string[]
}

/**
 * Copies the selection as blocks. In every list the copies of its selected snippets form one run
 * right after the last of them, in the same order, so duplicating b and c of a b c d gives
 * a b c b' c' d. The copies share one effect id mapping, so a copied RemoveEffect removes the copied
 * ApplyEffect and not the original.
 */
export function duplicateSnippetSubtrees(
  story: EditorStory,
  selectedIds: readonly string[]
): DuplicateSnippetsResult | null {
  const roots: readonly EditorNode[] = normalizeSnippetRoots(story, selectedIds)
  if (roots.length === 0) return null

  // Cloned in document order, so an ApplyEffect is copied before the RemoveEffect that refers to it.
  const effectIds: Map<string, string> = new Map()
  const copies: Map<string, EditorNode> = new Map()
  for (const root of roots) copies.set(root.id, cloneNodeWithNewIds(root, effectIds))

  const groups: Map<string | null, EditorNode[]> = new Map()
  for (const root of roots) {
    const parentId: string | null = findParentId(story.snippets, root.id)
    groups.set(parentId, [...(groups.get(parentId) ?? []), root])
  }

  let snippets: EditorNode[] = story.snippets
  for (const [parentId, group] of groups) {
    let afterId: string = group[group.length - 1].id
    for (const root of group) {
      const copy: EditorNode = copies.get(root.id) as EditorNode
      snippets = insertIntoList(snippets, parentId, afterId, copy)
      afterId = copy.id
    }
  }

  return {
    story: { ...story, snippets },
    duplicatedIds: roots.map((root: EditorNode): string => (copies.get(root.id) as EditorNode).id)
  }
}

/**
 * The roots of a selection: the selected snippets that do not sit inside another selected snippet,
 * in document order. Moving, copying or removing a root already covers everything inside it.
 */
export function normalizeSnippetRoots(
  story: EditorStory,
  selectedIds: readonly string[]
): EditorNode[] {
  const selected: Set<string> = new Set(selectedIds)
  const roots: EditorNode[] = []

  function visit(nodes: readonly EditorNode[], ancestorSelected: boolean): void {
    for (const node of nodes) {
      const isSelected: boolean = selected.has(node.id)
      if (isSelected && !ancestorSelected) roots.push(node)
      if (node.type === 'Parallel') visit(node.snippets, ancestorSelected || isSelected)
    }
  }

  visit(story.snippets, false)
  return roots
}

export function removeSnippetSubtrees(
  story: EditorStory,
  selectedIds: readonly string[]
): EditorStory {
  const roots: readonly EditorNode[] = normalizeSnippetRoots(story, selectedIds)
  if (roots.length === 0) return story

  const rootIds: Set<string> = new Set(roots.map((root: EditorNode): string => root.id))
  return { ...story, snippets: removeFromList(story.snippets, rootIds) }
}

/**
 * Picks the snippet to select once `removedIds` have been removed from `story`. A selection outside
 * the removed snippets stays where it is. Otherwise it moves to whatever takes the place of the
 * removed snippet that held it: the next sibling that survives, else the previous one, else the
 * parent.
 */
export function selectionAfterRemoval(
  story: EditorStory,
  removedIds: readonly string[],
  selectedId: string | null
): string | null {
  if (!selectedId) return null

  const roots: readonly EditorNode[] = normalizeSnippetRoots(story, removedIds)
  const holder: EditorNode | undefined = roots.find((root: EditorNode): boolean =>
    subtreeContains(root, selectedId)
  )
  if (!holder) return selectedId

  const removed: Set<string> = new Set(roots.map((root: EditorNode): string => root.id))
  const siblings: readonly EditorNode[] | null = findSiblingList(story.snippets, holder.id)
  if (siblings) {
    const index: number = siblings.findIndex((node: EditorNode): boolean => node.id === holder.id)
    const survives = (node: EditorNode): boolean => !removed.has(node.id)
    const neighbor: EditorNode | undefined =
      siblings.slice(index + 1).find(survives) ?? siblings.slice(0, index).reverse().find(survives)
    if (neighbor) return neighbor.id
  }

  return findParentId(story.snippets, holder.id)
}

export function updateSnippet(
  story: EditorStory,
  id: string,
  update: (node: EditorNode) => EditorNode
): EditorStory {
  return {
    ...story,
    snippets: updateList(story.snippets, id, update)
  }
}

export function updateSnippetValue(
  story: EditorStory,
  id: string,
  path: readonly string[],
  value: unknown
): EditorStory {
  return updateSnippet(story, id, (node: EditorNode): EditorNode => {
    // Field paths are supplied by the builtin definition layer and only target snippet data.
    return setValueAtPath(node, path, value) as EditorNode
  })
}

export function countSnippetSubtree(node: EditorNode): number {
  if (node.type !== 'Parallel') return 1
  return (
    1 +
    node.snippets.reduce(
      (count: number, child: EditorNode): number => count + countSnippetSubtree(child),
      0
    )
  )
}

export function findParentId(nodes: readonly EditorNode[], childId: string | null): string | null {
  if (!childId) return null

  for (const node of nodes) {
    if (node.type !== 'Parallel') continue
    if (node.snippets.some((child: EditorNode): boolean => child.id === childId)) return node.id

    const nestedParentId: string | null = findParentId(node.snippets, childId)
    if (nestedParentId) return nestedParentId
  }

  return null
}

export function findAssetReferences(
  story: EditorStory,
  assetKind: StoryAssetKind,
  key: string
): StoryAssetReference[] {
  const references: StoryAssetReference[] = []

  visitNodes(story.snippets, (node: EditorNode): void => {
    if (nodeReferencesAsset(node, assetKind, key)) {
      references.push({ snippetId: node.id, snippetType: node.type })
    }
  })

  return references
}

export function renameAssetReferences(
  story: EditorStory,
  assetKind: StoryAssetKind,
  oldKey: string,
  newKey: string
): EditorStory {
  return {
    ...story,
    snippets: renameAssetReferencesInList(story.snippets, assetKind, oldKey, newKey)
  }
}

export function repairLegacyAssetDefaults(story: EditorStory, assets: ProjectAssets): EditorStory {
  return {
    ...story,
    snippets: repairLegacyAssetDefaultsInList(story.snippets, assets)
  }
}

function repairLegacyAssetDefaultsInList(
  nodes: readonly EditorNode[],
  assets: ProjectAssets
): EditorNode[] {
  return nodes.map((node: EditorNode): EditorNode => {
    let repaired: EditorNode = node
    const definition = getBuiltinSnippetDefinition(node.type)
    for (const field of definition.fields) {
      if (field.kind !== 'asset' || field.optional) continue
      const placeholder: string = {
        models: 'model',
        backgrounds: 'background',
        voices: 'voice',
        effects: 'effect'
      }[field.assetKind]
      const currentValue: unknown = getValueAtPath(repaired, field.path)
      const firstKey: string | undefined = Object.keys(assets[field.assetKind])[0]
      if (currentValue === placeholder && !assets[field.assetKind][placeholder] && firstKey) {
        repaired = setValueAtPath(repaired, field.path, firstKey) as EditorNode
      }
    }

    if (repaired.type === 'Parallel') {
      return {
        ...repaired,
        snippets: repairLegacyAssetDefaultsInList(repaired.snippets, assets)
      }
    }
    return repaired
  })
}

function findNodeInList(nodes: readonly EditorNode[], id: string): EditorNode | null {
  for (const node of nodes) {
    if (node.id === id) return node
    if (node.type === 'Parallel') {
      const nested: EditorNode | null = findNodeInList(node.snippets, id)
      if (nested) return nested
    }
  }

  return null
}

function subtreeContains(node: EditorNode, id: string): boolean {
  if (node.id === id) return true
  return (
    node.type === 'Parallel' &&
    node.snippets.some((child: EditorNode): boolean => subtreeContains(child, id))
  )
}

/** The list that directly holds `id`: the top level or the children of a Parallel snippet. */
function findSiblingList(nodes: readonly EditorNode[], id: string): readonly EditorNode[] | null {
  if (nodes.some((node: EditorNode): boolean => node.id === id)) return nodes

  for (const node of nodes) {
    if (node.type !== 'Parallel') continue
    const nested: readonly EditorNode[] | null = findSiblingList(node.snippets, id)
    if (nested) return nested
  }

  return null
}

function getValueAtPath(value: unknown, path: readonly string[]): unknown {
  let current: unknown = value
  for (const segment of path) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return undefined
    current = (current as Record<string, unknown>)[segment]
  }
  return current
}

function findNodePathInList(
  nodes: readonly EditorNode[],
  id: string,
  parentPath: readonly number[]
): readonly number[] | null {
  for (let index = 0; index < nodes.length; index += 1) {
    const node: EditorNode = nodes[index]
    const path: readonly number[] = [...parentPath, index]
    if (node.id === id) return path
    if (node.type === 'Parallel') {
      const nested: readonly number[] | null = findNodePathInList(node.snippets, id, path)
      if (nested) return nested
    }
  }

  return null
}

function insertIntoList(
  nodes: readonly EditorNode[],
  parentId: string | null,
  afterId: string | null,
  inserted: EditorNode
): EditorNode[] {
  if (!parentId) return insertAfter(nodes, afterId, inserted)

  return nodes.map((node: EditorNode): EditorNode => {
    if (node.type !== 'Parallel') return node
    if (node.id === parentId) {
      return {
        ...node,
        snippets: insertAfter(node.snippets, afterId, inserted)
      }
    }

    return {
      ...node,
      snippets: insertIntoList(node.snippets, parentId, afterId, inserted)
    }
  })
}

function insertAfter(
  nodes: readonly EditorNode[],
  afterId: string | null,
  inserted: EditorNode
): EditorNode[] {
  if (!afterId) return [...nodes, inserted]

  const index: number = nodes.findIndex((node: EditorNode): boolean => node.id === afterId)
  if (index < 0) return [...nodes, inserted]
  return [...nodes.slice(0, index + 1), inserted, ...nodes.slice(index + 1)]
}

function removeFromList(
  nodes: readonly EditorNode[],
  removedIds: ReadonlySet<string>
): EditorNode[] {
  return nodes.reduce((next: EditorNode[], node: EditorNode): EditorNode[] => {
    if (removedIds.has(node.id)) return next
    if (node.type === 'Parallel') {
      next.push({ ...node, snippets: removeFromList(node.snippets, removedIds) })
      return next
    }

    next.push(node)
    return next
  }, [])
}

function updateList(
  nodes: readonly EditorNode[],
  id: string,
  update: (node: EditorNode) => EditorNode
): EditorNode[] {
  return nodes.map((node: EditorNode): EditorNode => {
    if (node.id === id) return update(node)
    if (node.type !== 'Parallel') return node
    return {
      ...node,
      snippets: updateList(node.snippets, id, update)
    }
  })
}

function cloneNodeWithNewIds(
  node: EditorNode,
  effectIds: Map<string, string> = new Map()
): EditorNode {
  const id: string = createStorySnippetId()
  if (node.type === 'ApplyEffect') {
    const effectId: string = `effect-${id.slice(0, 8)}`
    effectIds.set(node.data.effectId, effectId)
    return structuredClone({
      ...node,
      id,
      data: { ...node.data, effectId }
    }) as EditorNode
  }
  if (node.type === 'RemoveEffect') {
    return structuredClone({
      ...node,
      id,
      data: { ...node.data, effectId: effectIds.get(node.data.effectId) ?? node.data.effectId }
    }) as EditorNode
  }
  if (node.type !== 'Parallel') {
    return structuredClone({ ...node, id }) as EditorNode
  }

  return {
    ...node,
    id,
    snippets: node.snippets.map(
      (child: EditorNode): EditorNode => cloneNodeWithNewIds(child, effectIds)
    )
  }
}

function setValueAtPath(value: unknown, path: readonly string[], nextValue: unknown): unknown {
  if (path.length === 0) return nextValue

  const [key, ...remainingPath] = path
  const record: Record<string, unknown> = isRecord(value) ? value : {}

  return {
    ...record,
    [key]: setValueAtPath(record[key], remainingPath, nextValue)
  }
}

function visitNodes(nodes: readonly EditorNode[], visit: (node: EditorNode) => void): void {
  for (const node of nodes) {
    visit(node)
    if (node.type === 'Parallel') visitNodes(node.snippets, visit)
  }
}

function nodeReferencesAsset(node: EditorNode, assetKind: StoryAssetKind, key: string): boolean {
  if (assetKind === 'backgrounds') {
    return node.type === 'ChangeBackgroundImage' && node.data.background === key
  }

  if (assetKind === 'voices') {
    return node.type === 'Talk' && node.data.voice === key
  }

  if (assetKind === 'effects') {
    return (
      node.type === 'ApplyEffect' &&
      node.data.effect.type === 'Natsume' &&
      node.data.effect.asset === key
    )
  }

  if (assetKind !== 'models') return false

  switch (node.type) {
    case 'LayoutAppear':
    case 'LayoutClear':
    case 'Move':
    case 'Motion':
    case 'DoParam':
      return node.data.model === key
    case 'Talk':
      return node.data.model === key
    case 'ApplyEffect':
      return node.data.target.type === 'Model' && node.data.target.model === key
    default:
      return false
  }
}

function renameAssetReferencesInList(
  nodes: readonly EditorNode[],
  assetKind: StoryAssetKind,
  oldKey: string,
  newKey: string
): EditorNode[] {
  return nodes.map((node: EditorNode): EditorNode => {
    const renamedNode: EditorNode = renameNodeAssetReference(node, assetKind, oldKey, newKey)
    if (renamedNode.type !== 'Parallel') return renamedNode
    return {
      ...renamedNode,
      snippets: renameAssetReferencesInList(renamedNode.snippets, assetKind, oldKey, newKey)
    }
  })
}

function renameNodeAssetReference(
  node: EditorNode,
  assetKind: StoryAssetKind,
  oldKey: string,
  newKey: string
): EditorNode {
  if (assetKind === 'backgrounds' && node.type === 'ChangeBackgroundImage') {
    return node.data.background === oldKey
      ? { ...node, data: { ...node.data, background: newKey } }
      : node
  }
  if (assetKind === 'voices' && node.type === 'Talk') {
    return node.data.voice === oldKey ? { ...node, data: { ...node.data, voice: newKey } } : node
  }
  if (assetKind === 'effects') {
    return node.type === 'ApplyEffect' &&
      node.data.effect.type === 'Natsume' &&
      node.data.effect.asset === oldKey
      ? {
          ...node,
          data: { ...node.data, effect: { ...node.data.effect, asset: newKey } }
        }
      : node
  }
  if (assetKind !== 'models') return node

  switch (node.type) {
    case 'LayoutAppear':
    case 'LayoutClear':
    case 'Move':
    case 'Motion':
    case 'DoParam':
      return node.data.model === oldKey
        ? ({ ...node, data: { ...node.data, model: newKey } } as EditorNode)
        : node
    case 'Talk':
      return node.data.model === oldKey ? { ...node, data: { ...node.data, model: newKey } } : node
    case 'ApplyEffect':
      return node.data.target.type === 'Model' && node.data.target.model === oldKey
        ? {
            ...node,
            data: { ...node.data, target: { type: 'Model', model: newKey } }
          }
        : node
    default:
      return node
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
