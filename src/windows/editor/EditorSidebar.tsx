import type {
  ChangeEvent,
  JSX,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLongPressContextMenu } from '@/hooks/useLongPressContextMenu'
import { ExtensionSlot, useExtensionSnapshot, type RegisteredSnippetTemplate } from '@/extensions'
import type { LucideIcon } from 'lucide-react'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Copy,
  Film,
  Pencil,
  FolderPlus,
  GripVertical,
  ImagePlus,
  IndentDecrease,
  IndentIncrease,
  LibraryBig,
  Play,
  Plus,
  Puzzle,
  Search,
  SquareCheck,
  SquareMinus,
  Trash2,
  UserPlus,
  Volume2,
  WandSparkles
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import { Input } from '@/components/ui/Input'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/ContextMenu'
import {
  builtinSnippetDefinitions,
  type BuiltinSnippetDefinition,
  type StoryAssetKind
} from '@/story'
import type { ProjectAssetKind, ProjectAssets } from '@/project/assets'
import { isVideoBackgroundPath } from '@/lib/projectAssetMedia'
import { projectAssetUrl } from '@/lib/projectAssetUrl'
import { isDesktopRuntime } from '@/lib/platform'
import { cn } from '@/lib/style'
import type { ClickModifierBinding } from '@/settings/types'
import { ActionSheet, type ActionSheetItem } from './ActionSheet'
import {
  getAssetItems,
  NODE_PRESENTATIONS,
  TONE_CLASS_NAMES,
  type EditorAssetSelection,
  type FlatTreeNode,
  type NodePresentation
} from './editorCatalog'
import { formatNodeSummary } from './editorCatalog'
import type { AddableSnippetType, EditorNode } from './editorDocument'
import { selectModeForClick, type SelectMode } from './editorSelection'
import {
  dragSourceIds,
  isInvalidBatchDropTarget,
  isPathDescendant,
  resolveContextMoves,
  type SnippetDropPlacement,
  type StoryContextMoves,
  type StoryMoveTarget
} from './editorTree'
import { useTranslation } from 'react-i18next'
import {
  localizeAssetKind,
  localizeSnippetCategory,
  localizeSnippetDescription
} from './editorLocalization'

export type EditorSidebarTab = 'story' | 'assets'

type StoryDropTarget = {
  nodeId: string
  placement: SnippetDropPlacement
  indicatorNodeId: string
  indicatorPlacement: SnippetDropPlacement
  indicatorDepth: number
}

export function EditorSidebar({
  activePanel,
  searchQuery,
  compactToolbar,
  touchMode,
  treeNodes,
  selectedNodeId,
  selectedNodeIds,
  multiSelectActive,
  rangeSelect,
  activeSnippetIds,
  expandedParallelIds,
  assets,
  selectedAsset,
  addDialogOpen,
  projectPath,
  onActivePanelChange,
  onSearchQueryChange,
  onSelectNode,
  onContextSelectSnippet,
  onPreviewSnippet,
  onDuplicateSnippet,
  onDeleteSnippet,
  onClearSelection,
  onEditSnippet,
  onToggleParallel,
  onMoveSnippet,
  onSelectAsset,
  onAddDialogOpenChange,
  onAddSnippet,
  onAddExtensionSnippet,
  onImportAsset,
  onRegisterModel
}: {
  activePanel: EditorSidebarTab
  searchQuery: string
  compactToolbar: boolean
  touchMode: boolean
  treeNodes: readonly FlatTreeNode[]
  selectedNodeId: string | null
  selectedNodeIds: ReadonlySet<string>
  /** Touch multi-select: a tap toggles a snippet instead of selecting only it. */
  multiSelectActive: boolean
  /** The keys held while clicking to select a range. */
  rangeSelect: ClickModifierBinding
  activeSnippetIds: ReadonlySet<string>
  expandedParallelIds: ReadonlySet<string>
  assets: ProjectAssets
  selectedAsset: EditorAssetSelection | null
  addDialogOpen: boolean
  projectPath: string
  onActivePanelChange: (panel: EditorSidebarTab) => void
  onSearchQueryChange: (query: string) => void
  onSelectNode: (nodeId: string, mode: SelectMode) => void
  onContextSelectSnippet: (nodeId: string) => void
  onPreviewSnippet: (nodeId: string) => void
  onDuplicateSnippet: (nodeId: string) => void
  onDeleteSnippet: (nodeId: string) => void
  onEditSnippet?: (nodeId: string) => void
  onToggleParallel: (nodeId: string) => void
  onClearSelection: () => void
  onMoveSnippet: (
    sourceIds: readonly string[],
    targetId: string,
    placement: SnippetDropPlacement
  ) => void
  onSelectAsset: (selection: EditorAssetSelection) => void
  onAddDialogOpenChange: (open: boolean) => void
  onAddSnippet: (type: AddableSnippetType) => void
  onAddExtensionSnippet?: (template: RegisteredSnippetTemplate) => void
  onImportAsset: (kind: Exclude<ProjectAssetKind, 'models'>) => void
  onRegisterModel: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const searchLabel: string =
    activePanel === 'story' ? t('editor.searchSnippets') : t('editor.searchAssets')
  const searching: boolean = searchQuery.trim().length > 0
  const dragEnabled: boolean = !searching
  const dragDisabledHint: string = t('editor.dragDisabledHint')

  return (
    <aside className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden border-r bg-muted/20">
      {compactToolbar ? null : (
        <>
          <div className="flex h-12 shrink-0 items-center border-b px-3">
            <div className="flex h-8 items-center rounded-md bg-muted p-0.5">
              <TabButton
                active={activePanel === 'story'}
                label={t('editor.story')}
                onClick={(): void => onActivePanelChange('story')}
              />
              <TabButton
                active={activePanel === 'assets'}
                label={t('editor.assets')}
                onClick={(): void => onActivePanelChange('assets')}
              />
            </div>
            {activePanel === 'story' ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                data-tour="editor-add-snippet"
                className="ml-auto size-8 shrink-0"
                aria-label={t('editor.addSnippet')}
                title={t('editor.addSnippet')}
                onClick={(): void => onAddDialogOpenChange(true)}
              >
                <Plus className="size-4" />
              </Button>
            ) : (
              <LibraryBig className="ml-auto size-4 shrink-0 text-muted-foreground" />
            )}
          </div>

          <div className="border-b p-3">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                aria-label={searchLabel}
                placeholder={searchLabel}
                value={searchQuery}
                className="h-8 border-none bg-background pl-8 text-xs shadow-xs"
                onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                  onSearchQueryChange(event.currentTarget.value)
                }
              />
            </div>
          </div>
        </>
      )}

      {activePanel === 'story' ? (
        <StoryTree
          nodes={treeNodes}
          selectedNodeId={selectedNodeId}
          selectedNodeIds={selectedNodeIds}
          multiSelectActive={multiSelectActive}
          rangeSelect={rangeSelect}
          activeSnippetIds={activeSnippetIds}
          expandedParallelIds={expandedParallelIds}
          onSelect={onSelectNode}
          onContextSelect={onContextSelectSnippet}
          onPreview={onPreviewSnippet}
          onDuplicate={onDuplicateSnippet}
          onDelete={onDeleteSnippet}
          onClearSelection={onClearSelection}
          onToggleParallel={onToggleParallel}
          onMove={onMoveSnippet}
          dragEnabled={dragEnabled}
          touchMode={touchMode}
          dragDisabledHint={dragDisabledHint}
          bottomInset={compactToolbar}
          onEdit={onEditSnippet}
          onAdd={(): void => onAddDialogOpenChange(true)}
        />
      ) : (
        <AssetLibrary
          assets={assets}
          query={searchQuery}
          selectedAsset={selectedAsset}
          projectPath={projectPath}
          onSelect={onSelectAsset}
          onImport={onImportAsset}
          onRegisterModel={onRegisterModel}
        />
      )}

      {compactToolbar && activePanel === 'story' ? (
        <Button
          type="button"
          size="icon"
          data-tour="editor-add-snippet"
          className="absolute right-4 bottom-4 z-10 size-12 rounded-full shadow-lg"
          aria-label={t('editor.addSnippet')}
          title={t('editor.addSnippet')}
          onClick={(): void => onAddDialogOpenChange(true)}
        >
          <Plus className="size-5" />
        </Button>
      ) : null}

      <AddSnippetDialog
        open={addDialogOpen}
        assets={assets}
        onOpenChange={onAddDialogOpenChange}
        onAdd={onAddSnippet}
        onAddExtensionSnippet={onAddExtensionSnippet}
      />
      <ExtensionSlot
        name="editor.sidebar.footer"
        className="shrink-0 flex-col items-stretch border-t px-3 py-2"
      />
    </aside>
  )
}

function TabButton({
  active,
  label,
  onClick
}: {
  active: boolean
  label: string
  onClick: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      className={cn(
        'h-8 rounded-sm px-3 text-xs transition-colors sm:h-7',
        active
          ? 'bg-background font-medium shadow-xs'
          : 'text-muted-foreground hover:text-foreground'
      )}
      onClick={onClick}
    >
      {label}
    </button>
  )
}

const TOUCH_ROW_DRAG_LONG_PRESS_MS: number = 380
// Movement that decides whether a touch is a scroll or a horizontal swipe. It also cancels the
// long press that would arm a drag.
const TOUCH_AXIS_LOCK_PX: number = 10
// How far a swipe must travel, and how much more horizontal than vertical, to select a snippet.
const SWIPE_COMMIT_PX: number = 48
const SWIPE_MAX_PX: number = 72
const DOUBLE_TAP_MS: number = 300
const DRAG_ACTIVATE_PX: number = 6
const DRAG_AUTO_SCROLL_EDGE_PX: number = 56
const DRAG_AUTO_SCROLL_MAX_PX_PER_FRAME: number = 18

function StoryTree({
  nodes,
  selectedNodeId,
  selectedNodeIds,
  multiSelectActive,
  rangeSelect,
  activeSnippetIds,
  expandedParallelIds,
  onSelect,
  onContextSelect,
  onPreview,
  onDuplicate,
  onDelete,
  onClearSelection,
  onToggleParallel,
  onMove,
  dragEnabled,
  touchMode,
  dragDisabledHint,
  bottomInset,
  onEdit,
  onAdd
}: {
  nodes: readonly FlatTreeNode[]
  selectedNodeId: string | null
  selectedNodeIds: ReadonlySet<string>
  multiSelectActive: boolean
  rangeSelect: ClickModifierBinding
  activeSnippetIds: ReadonlySet<string>
  expandedParallelIds: ReadonlySet<string>
  onSelect: (nodeId: string, mode: SelectMode) => void
  onContextSelect: (nodeId: string) => void
  onPreview: (nodeId: string) => void
  onDuplicate: (nodeId: string) => void
  onDelete: (nodeId: string) => void
  onClearSelection: () => void
  onToggleParallel: (nodeId: string) => void
  onMove: (sourceIds: readonly string[], targetId: string, placement: SnippetDropPlacement) => void
  dragEnabled: boolean
  touchMode: boolean
  dragDisabledHint: string
  bottomInset: boolean
  onEdit?: (nodeId: string) => void
  onAdd: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const treeRef = useRef<HTMLDivElement | null>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const autoScrollFrameRef = useRef<number | null>(null)
  const dragPointerRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickRef = useRef<boolean>(false)
  const pointerRef = useRef<{
    pointerId: number
    sourceId: string
    startX: number
    startY: number
    lastY: number
    active: boolean
    armed: boolean
    requiresLongPress: boolean
    moved: boolean
    /** Decided by the first movement of a touch: scrolling the list or swiping a row. */
    axis: 'x' | 'y' | null
  } | null>(null)
  const dropTargetRef = useRef<StoryDropTarget | null>(null)
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<StoryDropTarget | null>(null)
  const [pressedNodeId, setPressedNodeId] = useState<string | null>(null)
  const [actionNodeId, setActionNodeId] = useState<string | null>(null)
  const [actionSheetOpen, setActionSheetOpen] = useState<boolean>(false)
  const [swipe, setSwipe] = useState<{ nodeId: string; offset: number } | null>(null)
  const lastTapRef = useRef<{ nodeId: string; at: number } | null>(null)

  useEffect((): (() => void) => {
    return (): void => {
      clearLongPressTimer()
      clearAutoScroll()
    }
  }, [])

  function clearLongPressTimer(): void {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  function clearAutoScroll(): void {
    if (autoScrollFrameRef.current !== null) {
      window.cancelAnimationFrame(autoScrollFrameRef.current)
      autoScrollFrameRef.current = null
    }
    dragPointerRef.current = null
  }

  function updateDropTarget(nextTarget: StoryDropTarget | null): void {
    dropTargetRef.current = nextTarget
    setDropTarget(nextTarget)
  }

  function resetPointerState(event?: ReactPointerEvent<HTMLDivElement>): void {
    clearLongPressTimer()
    clearAutoScroll()
    if (event && treeRef.current?.hasPointerCapture(event.pointerId)) {
      treeRef.current.releasePointerCapture(event.pointerId)
    }
    pointerRef.current = null
    setDraggedNodeId(null)
    setPressedNodeId(null)
    setSwipe(null)
    updateDropTarget(null)
  }

  function armPointerDrag(pointerId: number): void {
    const pointer: typeof pointerRef.current = pointerRef.current
    if (!pointer || pointer.pointerId !== pointerId || pointer.armed) return
    pointer.armed = true
    setPressedNodeId(pointer.sourceId)
    treeRef.current?.setPointerCapture(pointerId)
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.button !== 0) return
    if (!(event.target instanceof Element)) return
    if (event.target.closest('[data-no-drag]')) return

    const row: HTMLElement | null = event.target.closest<HTMLElement>('[data-snippet-id]')
    const sourceId: string | undefined = row?.dataset.snippetId
    if (!sourceId) return

    const fromHandle: boolean = Boolean(event.target.closest('[data-drag-handle]'))
    // Desktop: grip-handle drag only. Touch: the whole row, where a long press arms a drag and
    // releasing without moving opens the actions.
    if (!touchMode && (!dragEnabled || !fromHandle)) return

    const requiresLongPress: boolean = touchMode
    clearLongPressTimer()
    suppressClickRef.current = false
    pointerRef.current = {
      pointerId: event.pointerId,
      sourceId,
      startX: event.clientX,
      startY: event.clientY,
      lastY: event.clientY,
      active: false,
      armed: !requiresLongPress,
      requiresLongPress,
      moved: false,
      axis: null
    }

    event.currentTarget.setPointerCapture(event.pointerId)
    if (!requiresLongPress) return

    longPressTimerRef.current = window.setTimeout((): void => {
      longPressTimerRef.current = null
      armPointerDrag(event.pointerId)
    }, TOUCH_ROW_DRAG_LONG_PRESS_MS)
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>): void {
    const pointer: typeof pointerRef.current = pointerRef.current
    if (!pointer || pointer.pointerId !== event.pointerId) return

    const distance: number = Math.hypot(
      event.clientX - pointer.startX,
      event.clientY - pointer.startY
    )

    if (!pointer.armed) {
      const dx: number = event.clientX - pointer.startX
      const dy: number = event.clientY - pointer.startY
      if (pointer.axis === null && distance > TOUCH_AXIS_LOCK_PX) {
        pointer.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y'
        pointer.moved = true
        clearLongPressTimer()
      }
      if (pointer.axis === 'x') {
        const offset: number = Math.round(Math.max(-SWIPE_MAX_PX, Math.min(SWIPE_MAX_PX, dx)))
        setSwipe(
          (
            current: { nodeId: string; offset: number } | null
          ): { nodeId: string; offset: number } =>
            current?.nodeId === pointer.sourceId && current.offset === offset
              ? current
              : { nodeId: pointer.sourceId, offset }
        )
      } else if (pointer.axis === 'y') {
        const tree: HTMLDivElement | null = treeRef.current
        if (tree) tree.scrollTop -= event.clientY - pointer.lastY
      }
      pointer.lastY = event.clientY
      event.preventDefault()
      return
    }

    if (!pointer.active) {
      if (distance < DRAG_ACTIVATE_PX) return
      if (!dragEnabled) return
      pointer.active = true
      suppressClickRef.current = true
      setDraggedNodeId(pointer.sourceId)
    }

    event.preventDefault()
    updateDragTarget(event.clientX, event.clientY)
    scheduleAutoScroll(event.clientX, event.clientY)
  }

  function updateDragTarget(clientX: number, clientY: number): void {
    const pointer: typeof pointerRef.current = pointerRef.current
    if (!pointer) return

    const element: Element | null = document.elementFromPoint(clientX, clientY)
    const row: HTMLElement | null = element?.closest<HTMLElement>('[data-snippet-id]') ?? null
    const targetId: string | undefined = row?.dataset.snippetId
    const source: FlatTreeNode | undefined = nodes.find(
      (candidate: FlatTreeNode): boolean => candidate.node.id === pointer.sourceId
    )
    const target: FlatTreeNode | undefined = nodes.find(
      (candidate: FlatTreeNode): boolean => candidate.node.id === targetId
    )
    if (!source) {
      updateDropTarget(null)
      return
    }

    const treeBounds: DOMRect | undefined = treeRef.current?.getBoundingClientRect()
    const outdentTarget: StoryDropTarget | null = resolveOutdentTarget(
      clientX,
      treeBounds,
      source,
      target,
      nodes
    )
    if (outdentTarget) {
      updateDropTarget(outdentTarget)
      return
    }

    if (!target) {
      const rootEndTarget: StoryDropTarget | null = resolveRootEndTarget(
        clientY,
        treeRef.current,
        source,
        nodes,
        dragSourceIds(selectedNodeIds, pointer.sourceId)
      )
      updateDropTarget(rootEndTarget)
      return
    }

    if (isInvalidBatchDropTarget(target, nodes, dragSourceIds(selectedNodeIds, pointer.sourceId))) {
      updateDropTarget(null)
      return
    }

    const placement: SnippetDropPlacement = resolveDropPlacement(
      clientY,
      row?.getBoundingClientRect(),
      target
    )
    updateDropTarget({
      nodeId: target.node.id,
      placement,
      indicatorNodeId: target.node.id,
      indicatorPlacement: placement,
      indicatorDepth: placement === 'inside' ? target.depth + 1 : target.depth
    })
  }

  function autoScrollDelta(clientY: number): number {
    const tree: HTMLDivElement | null = treeRef.current
    if (!tree) return 0

    const bounds: DOMRect = tree.getBoundingClientRect()
    const topDistance: number = clientY - bounds.top
    if (topDistance < DRAG_AUTO_SCROLL_EDGE_PX) {
      const intensity: number = 1 - Math.max(topDistance, 0) / DRAG_AUTO_SCROLL_EDGE_PX
      return -Math.ceil(DRAG_AUTO_SCROLL_MAX_PX_PER_FRAME * intensity)
    }

    const bottomDistance: number = bounds.bottom - clientY
    if (bottomDistance < DRAG_AUTO_SCROLL_EDGE_PX) {
      const intensity: number = 1 - Math.max(bottomDistance, 0) / DRAG_AUTO_SCROLL_EDGE_PX
      return Math.ceil(DRAG_AUTO_SCROLL_MAX_PX_PER_FRAME * intensity)
    }

    return 0
  }

  function scheduleAutoScroll(clientX: number, clientY: number): void {
    dragPointerRef.current = { x: clientX, y: clientY }
    if (autoScrollFrameRef.current !== null) return

    function scrollFrame(): void {
      const pointer: typeof pointerRef.current = pointerRef.current
      const dragPointer: { x: number; y: number } | null = dragPointerRef.current
      const tree: HTMLDivElement | null = treeRef.current
      if (!pointer?.active || !dragPointer || !tree) {
        autoScrollFrameRef.current = null
        return
      }

      const delta: number = autoScrollDelta(dragPointer.y)
      if (delta === 0) {
        autoScrollFrameRef.current = null
        return
      }

      const previousScrollTop: number = tree.scrollTop
      tree.scrollBy({ top: delta })
      updateDragTarget(dragPointer.x, dragPointer.y)
      if (tree.scrollTop === previousScrollTop) {
        autoScrollFrameRef.current = null
        return
      }
      autoScrollFrameRef.current = window.requestAnimationFrame(scrollFrame)
    }

    autoScrollFrameRef.current = window.requestAnimationFrame(scrollFrame)
  }

  function finishPointerDrag(event?: ReactPointerEvent<HTMLDivElement>): void {
    const pointer: typeof pointerRef.current = pointerRef.current
    if (!pointer || (event && pointer.pointerId !== event.pointerId)) return

    if (pointer.active && dropTargetRef.current) {
      onMove(
        [...dragSourceIds(selectedNodeIds, pointer.sourceId)],
        dropTargetRef.current.nodeId,
        dropTargetRef.current.placement
      )
      event?.preventDefault()
    }
    if (event?.type === 'pointerup' && pointer.requiresLongPress) {
      if (pointer.axis === 'x' && !pointer.armed) {
        const dx: number = event.clientX - pointer.startX
        const dy: number = event.clientY - pointer.startY
        if (Math.abs(dx) >= SWIPE_COMMIT_PX && Math.abs(dx) >= Math.abs(dy) * 2) {
          onSelect(pointer.sourceId, 'swipe')
        }
      } else if (!pointer.armed && !pointer.moved) {
        selectOrEdit(pointer.sourceId)
      } else if (
        pointer.armed &&
        !pointer.active &&
        Math.hypot(event.clientX - pointer.startX, event.clientY - pointer.startY) <
          DRAG_ACTIVATE_PX
      ) {
        onContextSelect(pointer.sourceId)
        setActionNodeId(pointer.sourceId)
        setActionSheetOpen(true)
      }
    }
    resetPointerState(event)
  }

  // A second tap on the same row within DOUBLE_TAP_MS edits it instead of previewing it again.
  function selectOrEdit(nodeId: string): void {
    // While picking several snippets a tap only toggles; there is no editing by double tap.
    if (multiSelectActive) {
      onSelect(nodeId, 'toggle')
      return
    }
    const now: number = performance.now()
    const last: { nodeId: string; at: number } | null = lastTapRef.current
    if (onEdit && last && last.nodeId === nodeId && now - last.at < DOUBLE_TAP_MS) {
      lastTapRef.current = null
      onEdit(nodeId)
      return
    }
    lastTapRef.current = { nodeId, at: now }
    onSelect(nodeId, 'replace')
  }

  // The whole selection moves together when the snippet belongs to it.
  function moveFrom(nodeId: string, target: StoryMoveTarget): void {
    onMove([...dragSourceIds(selectedNodeIds, nodeId)], target.nodeId, target.placement)
  }

  function buildSnippetActions(
    flatNode: FlatTreeNode,
    moves: StoryContextMoves
  ): ActionSheetItem[][] {
    const nodeId: string = flatNode.node.id
    const moveItem = (
      key: string,
      label: string,
      icon: JSX.Element,
      target: StoryMoveTarget | null
    ): ActionSheetItem => ({
      key,
      icon,
      label,
      disabled: !dragEnabled || !target,
      onSelect: (): void => {
        if (target) moveFrom(nodeId, target)
      }
    })
    const inSelection: boolean = selectedNodeIds.size > 1 && selectedNodeIds.has(nodeId)
    return [
      [
        ...(onEdit && !inSelection
          ? [
              {
                key: 'edit',
                icon: <Pencil />,
                label: t('editor.editSnippet'),
                onSelect: (): void => onEdit(nodeId)
              }
            ]
          : []),
        {
          key: 'preview',
          icon: <Play />,
          label: t('editor.previewFromHere'),
          onSelect: (): void => onPreview(nodeId)
        },
        {
          key: 'copy',
          icon: <Copy />,
          label: inSelection ? t('editor.copySnippets') : t('editor.copySnippet'),
          onSelect: (): void => onDuplicate(nodeId)
        }
      ],
      [
        moveItem('up', t('editor.moveUp'), <ArrowUp />, moves.up),
        moveItem('down', t('editor.moveDown'), <ArrowDown />, moves.down),
        moveItem('indent', t('editor.moveIntoParallel'), <IndentIncrease />, moves.indent),
        moveItem('outdent', t('editor.moveOutParallel'), <IndentDecrease />, moves.outdent)
      ],
      [
        {
          key: 'delete',
          icon: <Trash2 />,
          label: inSelection ? t('editor.deleteSnippets') : t('editor.deleteSnippet'),
          destructive: true,
          onSelect: (): void => onDelete(nodeId)
        }
      ]
    ]
  }

  const actionNode: FlatTreeNode | undefined = nodes.find(
    (candidate: FlatTreeNode): boolean => candidate.node.id === actionNodeId
  )
  const actionGroups: ActionSheetItem[][] = actionNode
    ? buildSnippetActions(actionNode, resolveContextMoves(nodes, actionNode, selectedNodeIds))
    : []

  function handleSelect(nodeId: string, mode: SelectMode): void {
    if (suppressClickRef.current) {
      suppressClickRef.current = false
      return
    }
    onSelect(nodeId, mode)
  }

  const selectionCount: number = selectedNodeIds.size
  const multiSelection: boolean = selectionCount > 1 || multiSelectActive
  // Only changes with the tree or the selection, not while a finger moves.
  const contextMovesById: ReadonlyMap<string, StoryContextMoves> = useMemo(
    (): ReadonlyMap<string, StoryContextMoves> =>
      new Map(
        nodes.map((flatNode: FlatTreeNode): [string, StoryContextMoves] => [
          flatNode.node.id,
          resolveContextMoves(nodes, flatNode, selectedNodeIds)
        ])
      ),
    [nodes, selectedNodeIds]
  )

  return (
    <>
      <SelectionBar
        visible={multiSelection}
        count={selectionCount}
        touchMode={touchMode}
        onClear={onClearSelection}
      />
      <div
        ref={treeRef}
        data-tour="editor-story-tree"
        className={cn(
          'min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2 py-3 select-none scrollbar-thin scrollbar-thumb-muted-foreground/25 scrollbar-track-transparent',
          bottomInset && 'pb-20'
        )}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointerDrag}
        onPointerCancel={finishPointerDrag}
      >
        <div className="space-y-0.5">
          {nodes.map((flatNode: FlatTreeNode, index: number): JSX.Element => {
            const nodeId: string = flatNode.node.id
            const contextMoves: StoryContextMoves = contextMovesById.get(
              nodeId
            ) as StoryContextMoves
            return (
              <StoryNodeRow
                key={nodeId}
                flatNode={flatNode}
                tourTarget={index === 0}
                selected={selectedNodeIds.has(nodeId)}
                primary={nodeId === selectedNodeId}
                multiSelection={multiSelection}
                rangeSelect={rangeSelect}
                active={activeSnippetIds.has(nodeId)}
                hasActiveSnippets={activeSnippetIds.size > 0}
                expanded={expandedParallelIds.has(nodeId)}
                dragEnabled={dragEnabled}
                touchMode={touchMode}
                dragDisabledHint={dragDisabledHint}
                dragging={
                  draggedNodeId !== null &&
                  dragSourceIds(selectedNodeIds, draggedNodeId).has(nodeId)
                }
                pressed={pressedNodeId === nodeId}
                swipeOffset={swipe?.nodeId === nodeId ? swipe.offset : 0}
                swiping={swipe !== null}
                dropPlacement={
                  dropTarget?.indicatorNodeId === nodeId ? dropTarget.indicatorPlacement : null
                }
                dropIndicatorDepth={
                  dropTarget?.indicatorNodeId === nodeId ? dropTarget.indicatorDepth : null
                }
                onSelect={handleSelect}
                onContextSelect={onContextSelect}
                onPreview={onPreview}
                onDuplicate={onDuplicate}
                onDelete={onDelete}
                onMove={moveFrom}
                contextMoves={contextMoves}
                onToggleParallel={onToggleParallel}
              />
            )
          })}
        </div>
        {nodes.length === 0 && (
          <div className="px-2 pt-8 text-center text-xs text-muted-foreground">
            {t('editor.emptyStory')}
          </div>
        )}
        <button
          type="button"
          className="mt-3 flex h-8 items-center gap-2 rounded-md px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={onAdd}
        >
          <Plus className="size-3.5" />
          {t('editor.addSnippet')}
        </button>
      </div>
      <ActionSheet
        open={actionSheetOpen}
        onOpenChange={setActionSheetOpen}
        title={
          actionNode && selectedNodeIds.size > 1 && selectedNodeIds.has(actionNode.node.id)
            ? t('editor.snippetsSelected', { count: selectedNodeIds.size })
            : (actionNode?.node.type ?? '')
        }
        groups={actionGroups}
      />
    </>
  )
}

/**
 * The count of selected snippets with a button that clears the selection. It grows in and out of
 * the layout, so the list below does not jump when a selection starts or ends.
 */
function SelectionBar({
  visible,
  count,
  touchMode,
  onClear
}: {
  visible: boolean
  count: number
  touchMode: boolean
  onClear: () => void
}): JSX.Element {
  const { t } = useTranslation()
  // The bar keeps its last count while it shrinks away.
  const [shownCount, setShownCount] = useState<number>(count)
  useEffect((): void => {
    if (visible) setShownCount(count)
  }, [visible, count])
  const displayedCount: number = visible ? count : shownCount

  return (
    <div
      className={cn(
        'grid shrink-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
        visible ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
      )}
      inert={!visible}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="flex h-10 items-center gap-2 border-b bg-emerald-500/5 px-3">
          <span role="status" className="text-xs font-medium">
            {t('editor.snippetsSelected', { count: displayedCount })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="ml-auto h-7 px-2 text-xs"
            onClick={onClear}
          >
            {touchMode ? t('editor.exitMultiSelect') : t('editor.clearSelection')}
          </Button>
        </div>
      </div>
    </div>
  )
}

function StoryNodeRow({
  flatNode,
  tourTarget,
  selected,
  primary,
  multiSelection,
  rangeSelect,
  active,
  hasActiveSnippets,
  expanded,
  dragEnabled,
  touchMode,
  dragDisabledHint,
  dragging,
  pressed,
  swipeOffset,
  swiping,
  dropPlacement,
  dropIndicatorDepth,
  onSelect,
  onContextSelect,
  onPreview,
  onDuplicate,
  onDelete,
  onMove,
  contextMoves,
  onToggleParallel
}: {
  flatNode: FlatTreeNode
  /** Marks the row the gesture tour points at. */
  tourTarget: boolean
  selected: boolean
  /** The snippet the inspector follows. Only told apart from the rest of a multi-selection. */
  primary: boolean
  /** Several snippets are selected, or a touch screen is picking them. */
  multiSelection: boolean
  rangeSelect: ClickModifierBinding
  active: boolean
  hasActiveSnippets: boolean
  expanded: boolean
  dragEnabled: boolean
  touchMode: boolean
  dragDisabledHint: string
  dragging: boolean
  pressed: boolean
  /** How far a swipe has pulled this row sideways, in pixels. */
  swipeOffset: number
  /** A swipe is in progress on some row, so no row eases back by itself. */
  swiping: boolean
  dropPlacement: SnippetDropPlacement | null
  dropIndicatorDepth: number | null
  onSelect: (nodeId: string, mode: SelectMode) => void
  onContextSelect: (nodeId: string) => void
  onPreview: (nodeId: string) => void
  onDuplicate: (nodeId: string) => void
  onDelete: (nodeId: string) => void
  onMove: (nodeId: string, target: StoryMoveTarget) => void
  contextMoves: StoryContextMoves
  onToggleParallel: (nodeId: string) => void
}): JSX.Element {
  const { t } = useTranslation()
  const node: EditorNode = flatNode.node
  const presentation: NodePresentation = NODE_PRESENTATIONS[node.type]
  const Icon: LucideIcon = presentation.icon
  const isParallel: boolean = node.type === 'Parallel'

  function moveTo(target: StoryMoveTarget | null): void {
    if (target) onMove(node.id, target)
  }

  const longPressHandlers = useLongPressContextMenu({
    onOpen: (): void => {
      onContextSelect(node.id)
    }
  })

  // How far into the swipe, from nothing to the distance that selects the snippet.
  const swipeProgress: number = Math.min(1, Math.abs(swipeOffset) / SWIPE_COMMIT_PX)
  // A swipe only deselects while several are being picked; on a lone selection it keeps it.
  const SwipeIcon: LucideIcon = selected && multiSelection ? SquareMinus : SquareCheck

  const row: JSX.Element = (
    <div
      className={cn(
        'relative transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none',
        dragging && 'opacity-35',
        pressed && 'scale-[0.98]',
        touchMode && 'touch-none select-none'
      )}
      style={{ paddingLeft: `${flatNode.depth * 18}px` }}
      data-snippet-id={node.id}
      data-tour={tourTarget ? 'editor-story-first-row' : undefined}
      onContextMenu={
        touchMode
          ? (event: ReactMouseEvent<HTMLDivElement>): void => {
              event.preventDefault()
            }
          : undefined
      }
      {...(touchMode ? {} : longPressHandlers)}
    >
      {dropPlacement === 'before' && (
        <span
          className="pointer-events-none absolute top-0 right-2 z-10 h-0.5 -translate-y-0.5 rounded-full bg-primary"
          style={{ left: `${(dropIndicatorDepth ?? flatNode.depth) * 18 + 8}px` }}
        />
      )}
      {dropPlacement === 'after' && (
        <span
          className="pointer-events-none absolute right-2 bottom-0 z-10 h-0.5 translate-y-0.5 rounded-full bg-primary"
          style={{ left: `${(dropIndicatorDepth ?? flatNode.depth) * 18 + 8}px` }}
        />
      )}
      {flatNode.depth > 0 && (
        <span className="pointer-events-none absolute top-0 bottom-1/2 left-[9px] border-l border-border" />
      )}
      {swipeOffset !== 0 && (
        <SwipeIcon
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-emerald-600 dark:text-emerald-400',
            swipeOffset > 0 ? 'left-2' : 'right-2'
          )}
          style={{ opacity: swipeProgress }}
        />
      )}
      <div
        className={cn(
          'relative',
          // The row follows the finger as it moves and eases back, or into place, when let go.
          !swiping && 'transition-transform duration-150 ease-out motion-reduce:transition-none'
        )}
        style={{
          transform: swipeOffset !== 0 ? `translateX(${swipeOffset}px)` : undefined
        }}
      >
        <button
          type="button"
          title={dragEnabled ? t('editor.dragHint') : dragDisabledHint}
          aria-pressed={multiSelection ? selected : undefined}
          className={cn(
            'group flex h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 pr-8 text-left transition-colors motion-reduce:transition-none',
            selected ? 'bg-emerald-500/10 text-foreground' : 'hover:bg-accent',
            selected && multiSelection && primary && 'ring-1 ring-emerald-500/40 ring-inset',
            swipeProgress >= 1 && 'bg-emerald-500/15',
            isParallel && !selected && 'bg-violet-500/[0.035]',
            dropPlacement === 'inside' && 'bg-violet-500/15 ring-1 ring-violet-500/60',
            touchMode && 'touch-none'
          )}
          onClick={(event: ReactMouseEvent<HTMLButtonElement>): void => {
            if (!touchMode) onSelect(node.id, selectModeForClick(event, rangeSelect))
          }}
        >
          <span
            data-drag-handle
            className={cn(
              'flex shrink-0',
              dragEnabled && 'touch-none cursor-grab active:cursor-grabbing'
            )}
            title={dragEnabled ? t('editor.dragHandle') : undefined}
          >
            <GripVertical
              className={cn(
                'size-3',
                touchMode && dragEnabled ? 'text-muted-foreground' : 'text-muted-foreground/45'
              )}
            />
          </span>
          <span
            className={cn(
              'flex size-6 shrink-0 items-center justify-center rounded-sm',
              TONE_CLASS_NAMES[presentation.tone]
            )}
          >
            <Icon className="size-3.5" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs font-medium">{node.type}</span>
            <span className="block truncate text-[11px] text-muted-foreground">
              {formatNodeSummary(node)}
            </span>
          </span>
          {(active || (!hasActiveSnippets && selected)) && (
            <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
          )}
        </button>
        {isParallel && (
          <button
            type="button"
            className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={expanded ? t('editor.collapseParallel') : t('editor.expandParallel')}
            title={expanded ? t('editor.collapseParallel') : t('editor.expandParallel')}
            data-no-drag
            onClick={(): void => onToggleParallel(node.id)}
          >
            {expanded ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
          </button>
        )}
        {isParallel && flatNode.childCount > 0 && (
          <span className="absolute right-9 bottom-1 font-mono text-[9px] text-violet-700/80">
            {flatNode.childCount}
          </span>
        )}
      </div>
    </div>
  )

  // Touch rows have no context menu trigger: the tree's gesture handling opens the action sheet.
  if (touchMode) return row

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild onContextMenu={(): void => onContextSelect(node.id)}>
        {row}
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52 font-medium select-none">
        <ContextMenuItem onClick={(): void => onPreview(node.id)}>
          <Play />
          {t('editor.previewFromHere')}
        </ContextMenuItem>
        <ContextMenuItem onClick={(): void => onDuplicate(node.id)}>
          <Copy />
          {selected && multiSelection ? t('editor.copySnippets') : t('editor.copySnippet')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem
          disabled={!dragEnabled || !contextMoves.up}
          onClick={(): void => moveTo(contextMoves.up)}
        >
          <ArrowUp />
          {t('editor.moveUp')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!dragEnabled || !contextMoves.down}
          onClick={(): void => moveTo(contextMoves.down)}
        >
          <ArrowDown />
          {t('editor.moveDown')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!dragEnabled || !contextMoves.indent}
          onClick={(): void => moveTo(contextMoves.indent)}
        >
          <IndentIncrease />
          {t('editor.moveIntoParallel')}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={!dragEnabled || !contextMoves.outdent}
          onClick={(): void => moveTo(contextMoves.outdent)}
        >
          <IndentDecrease />
          {t('editor.moveOutParallel')}
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onClick={(): void => onDelete(node.id)}>
          <Trash2 />
          {selected && multiSelection ? t('editor.deleteSnippets') : t('editor.deleteSnippet')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function resolveDropPlacement(
  clientY: number,
  bounds: DOMRect | undefined,
  target: FlatTreeNode
): SnippetDropPlacement {
  if (!bounds || bounds.height <= 0) return 'after'
  const relativeY: number = (clientY - bounds.top) / bounds.height

  if (target.node.type !== 'Parallel') return relativeY < 0.5 ? 'before' : 'after'
  if (relativeY < 0.28) return 'before'
  if (relativeY > 0.72) return 'after'
  return 'inside'
}

function resolveOutdentTarget(
  clientX: number,
  treeBounds: DOMRect | undefined,
  source: FlatTreeNode,
  target: FlatTreeNode | undefined,
  nodes: readonly FlatTreeNode[]
): StoryDropTarget | null {
  if (source.depth === 0 || !treeBounds) return null

  const outdentThreshold: number = treeBounds.left + 12 + source.depth * 18
  if (clientX >= outdentThreshold) return null

  const parentPath: readonly number[] = source.path.slice(0, -1)
  const parent: FlatTreeNode | undefined = nodes.find((candidate: FlatTreeNode): boolean =>
    pathsEqual(candidate.path, parentPath)
  )
  if (!parent || parent.node.type !== 'Parallel') return null
  if (
    target &&
    (target.node.id === parent.node.id || !isPathDescendant(target.path, parent.path))
  ) {
    return null
  }

  const lastDescendant: FlatTreeNode =
    findLastTreeNode(nodes, (candidate: FlatTreeNode): boolean =>
      isPathDescendant(candidate.path, parent.path)
    ) ?? parent

  return {
    nodeId: parent.node.id,
    placement: 'after',
    indicatorNodeId: lastDescendant.node.id,
    indicatorPlacement: 'after',
    indicatorDepth: parent.depth
  }
}

function resolveRootEndTarget(
  clientY: number,
  tree: HTMLDivElement | null,
  source: FlatTreeNode,
  nodes: readonly FlatTreeNode[],
  movingIds: ReadonlySet<string>
): StoryDropTarget | null {
  const rowElements: HTMLElement[] = tree
    ? Array.from(tree.querySelectorAll<HTMLElement>('[data-snippet-id]'))
    : []
  const lastRow: HTMLElement | undefined = rowElements.at(-1)
  if (!lastRow || clientY <= lastRow.getBoundingClientRect().bottom + 4) return null

  const lastRootNode: FlatTreeNode | undefined = findLastTreeNode(
    nodes,
    (candidate: FlatTreeNode): boolean => candidate.depth === 0 && !movingIds.has(candidate.node.id)
  )
  const lastVisibleNode: FlatTreeNode | undefined = nodes.at(-1)
  if (!lastRootNode || !lastVisibleNode || lastRootNode.node.id === source.node.id) return null

  return {
    nodeId: lastRootNode.node.id,
    placement: 'after',
    indicatorNodeId: lastVisibleNode.node.id,
    indicatorPlacement: 'after',
    indicatorDepth: 0
  }
}

function pathsEqual(left: readonly number[], right: readonly number[]): boolean {
  return (
    left.length === right.length &&
    left.every((index: number, depth: number): boolean => index === right[depth])
  )
}

function findLastTreeNode(
  nodes: readonly FlatTreeNode[],
  predicate: (node: FlatTreeNode) => boolean
): FlatTreeNode | undefined {
  for (let index: number = nodes.length - 1; index >= 0; index -= 1) {
    const node: FlatTreeNode = nodes[index]
    if (predicate(node)) return node
  }
  return undefined
}

function AssetLibrary({
  assets,
  query,
  selectedAsset,
  projectPath,
  onSelect,
  onImport,
  onRegisterModel
}: {
  assets: ProjectAssets
  query: string
  selectedAsset: EditorAssetSelection | null
  projectPath: string
  onSelect: (selection: EditorAssetSelection) => void
  onImport: (kind: Exclude<ProjectAssetKind, 'models'>) => void
  onRegisterModel: () => void
}): JSX.Element {
  const normalizedQuery: string = query.trim().toLocaleLowerCase()
  const kinds: readonly ProjectAssetKind[] = ['backgrounds', 'models', 'voices', 'effects']

  return (
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-3 scrollbar-thin scrollbar-thumb-muted-foreground/25 scrollbar-track-transparent">
      {kinds.map((kind: ProjectAssetKind): JSX.Element => {
        const items = getAssetItems(assets, kind).filter(
          (item): boolean =>
            !normalizedQuery ||
            item.name.toLocaleLowerCase().includes(normalizedQuery) ||
            item.detail.toLocaleLowerCase().includes(normalizedQuery)
        )
        return (
          <AssetGroup
            key={kind}
            kind={kind}
            items={items}
            selectedAsset={selectedAsset}
            projectPath={projectPath}
            onSelect={onSelect}
            onImport={onImport}
            onRegisterModel={onRegisterModel}
          />
        )
      })}
    </div>
  )
}

function AssetGroup({
  kind,
  items,
  selectedAsset,
  projectPath,
  onSelect,
  onImport,
  onRegisterModel
}: {
  kind: ProjectAssetKind
  items: readonly ReturnType<typeof getAssetItems>[number][]
  selectedAsset: EditorAssetSelection | null
  projectPath: string
  onSelect: (selection: EditorAssetSelection) => void
  onImport: (kind: Exclude<ProjectAssetKind, 'models'>) => void
  onRegisterModel: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const actionLabel: string = kind === 'models' ? t('common.register') : t('common.import')
  const ActionIcon: LucideIcon = ASSET_KIND_ICONS[kind]

  return (
    <section className="mb-4">
      <div className="mb-2 flex h-7 items-center px-2 text-xs text-muted-foreground">
        <span>{localizeAssetKind(kind)}</span>
        <span className="ml-1 font-mono text-[10px]">{items.length}</span>
        <button
          type="button"
          className="ml-auto inline-flex items-center gap-1 rounded-sm px-1.5 py-1 text-[11px] hover:bg-accent hover:text-foreground"
          onClick={(): void => {
            if (kind === 'models') {
              onRegisterModel()
            } else {
              onImport(kind)
            }
          }}
        >
          <ActionIcon className="size-3" />
          {actionLabel}
        </button>
      </div>
      {items.length > 0 ? (
        <div className="space-y-0.5">
          {items.map((item): JSX.Element => {
            const selected: boolean =
              selectedAsset?.kind === item.kind && selectedAsset.key === item.key
            return (
              <button
                key={`${item.kind}:${item.key}`}
                type="button"
                className={cn(
                  'flex h-11 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors',
                  selected ? 'bg-amber-500/10' : 'hover:bg-accent'
                )}
                onClick={(): void => onSelect({ kind: item.kind, key: item.key })}
              >
                <AssetThumbnail
                  kind={item.kind}
                  path={item.path}
                  projectPath={projectPath}
                  name={item.name}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">{item.name}</span>
                  <span className="block truncate text-[11px] text-muted-foreground">
                    {item.detail}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      ) : (
        <button
          type="button"
          className="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          onClick={(): void => {
            if (kind === 'models') {
              onRegisterModel()
            } else {
              onImport(kind)
            }
          }}
        >
          <FolderPlus className="size-3.5" />
          {t('editor.addFirstAsset', { action: actionLabel, kind: localizeAssetKind(kind) })}
        </button>
      )}
    </section>
  )
}

function AssetThumbnail({
  kind,
  path,
  projectPath,
  name
}: {
  kind: ProjectAssetKind
  path?: string
  projectPath: string
  name: string
}): JSX.Element {
  const [loadError, setLoadError] = useState<boolean>(false)

  if (kind === 'backgrounds' && path && !loadError) {
    const url: string = projectAssetUrl(projectPath, path)
    if (isVideoBackgroundPath(path)) {
      return (
        <span className="relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-sm border bg-muted/40">
          <video
            src={url}
            muted
            playsInline
            preload="metadata"
            aria-label={name}
            className="size-full object-cover"
            onError={(): void => setLoadError(true)}
          />
          <Film className="pointer-events-none absolute right-0.5 bottom-0.5 size-2.5 text-white drop-shadow" />
        </span>
      )
    }
    return (
      <span className="relative flex size-6 shrink-0 items-center justify-center overflow-hidden rounded-sm border bg-muted/40">
        <img
          src={url}
          alt={name}
          loading="lazy"
          className="size-full object-cover"
          onError={(): void => setLoadError(true)}
        />
      </span>
    )
  }

  return <AssetIcon kind={kind} />
}

const ASSET_KIND_ICONS: Record<ProjectAssetKind, LucideIcon> = {
  models: UserPlus,
  backgrounds: ImagePlus,
  voices: Volume2,
  effects: WandSparkles
}

const ASSET_KIND_TONES: Record<ProjectAssetKind, keyof typeof TONE_CLASS_NAMES> = {
  models: 'model',
  backgrounds: 'scene',
  voices: 'dialogue',
  effects: 'overlay'
}

function AssetIcon({ kind }: { kind: ProjectAssetKind }): JSX.Element {
  const Icon: LucideIcon = ASSET_KIND_ICONS[kind]
  const tone = ASSET_KIND_TONES[kind]
  return (
    <span
      className={cn(
        'flex size-6 shrink-0 items-center justify-center rounded-sm',
        TONE_CLASS_NAMES[tone]
      )}
    >
      <Icon className="size-3.5" />
    </span>
  )
}

function AddSnippetDialog({
  open,
  assets,
  onOpenChange,
  onAdd,
  onAddExtensionSnippet
}: {
  open: boolean
  assets: ProjectAssets
  onOpenChange: (open: boolean) => void
  onAdd: (type: AddableSnippetType) => void
  onAddExtensionSnippet?: (template: RegisteredSnippetTemplate) => void
}): JSX.Element {
  const { t } = useTranslation()
  const extensionSnapshot = useExtensionSnapshot()
  const desktopRuntime: boolean = isDesktopRuntime()
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState<string>('')
  const normalizedQuery: string = query.trim().toLocaleLowerCase()
  const filteredExtensionTemplates: readonly RegisteredSnippetTemplate[] =
    extensionSnapshot.snippetTemplates.filter((template: RegisteredSnippetTemplate): boolean => {
      if (!normalizedQuery) return true
      return `${template.label} ${template.description ?? ''} ${template.extensionId} ${template.name}`
        .toLocaleLowerCase()
        .includes(normalizedQuery)
    })
  const filteredDefinitions: readonly BuiltinSnippetDefinition[] = builtinSnippetDefinitions.filter(
    (definition: BuiltinSnippetDefinition): boolean => {
      if (definition.type === 'ext') return false
      if (!normalizedQuery) return true
      return [
        definition.type,
        definition.label,
        localizeSnippetCategory(definition.category),
        localizeSnippetDescription(definition)
      ].some((value: string): boolean => value.toLocaleLowerCase().startsWith(normalizedQuery))
    }
  )
  const categories: readonly string[] = Array.from(
    new Set(
      filteredDefinitions.map((definition: BuiltinSnippetDefinition): string => definition.category)
    )
  )

  useEffect((): void => {
    if (!open) {
      setQuery('')
    }
  }, [open])

  function missingAssetKindsFor(definition: BuiltinSnippetDefinition): StoryAssetKind[] {
    return Array.from(
      new Set(
        definition.fields.flatMap((field): StoryAssetKind[] =>
          field.kind === 'asset' &&
          !('optional' in field && field.optional) &&
          Object.keys(assets[field.assetKind]).length === 0
            ? [field.assetKind]
            : []
        )
      )
    )
  }

  function addFirstMatch(): void {
    const firstMatch: BuiltinSnippetDefinition | undefined = filteredDefinitions[0]
    if (firstMatch && missingAssetKindsFor(firstMatch).length === 0) onAdd(firstMatch.type)
  }

  const selectableDefinitions: readonly BuiltinSnippetDefinition[] = filteredDefinitions.filter(
    (definition: BuiltinSnippetDefinition): boolean => missingAssetKindsFor(definition).length === 0
  )

  function focusDefinition(dialogContent: HTMLElement, type: AddableSnippetType): void {
    const button: HTMLButtonElement | undefined = Array.from(
      dialogContent.querySelectorAll<HTMLButtonElement>('[data-snippet-option]')
    ).find((element: HTMLButtonElement): boolean => element.dataset.snippetOption === type)
    button?.focus()
  }

  function focusFirstSelectableDefinition(dialogContent: HTMLElement): void {
    const firstDefinition: BuiltinSnippetDefinition | undefined = selectableDefinitions[0]
    if (firstDefinition) focusDefinition(dialogContent, firstDefinition.type)
  }

  function handleSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      const dialogContent: HTMLElement | null = event.currentTarget.closest<HTMLElement>(
        '[data-slot="dialog-content"]'
      )
      if (dialogContent) focusFirstSelectableDefinition(dialogContent)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      addFirstMatch()
    }
  }

  function handleDefinitionKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    type: AddableSnippetType
  ): void {
    const currentIndex: number = selectableDefinitions.findIndex(
      (definition: BuiltinSnippetDefinition): boolean => definition.type === type
    )
    if (currentIndex < 0) return

    let nextIndex: number = currentIndex
    if (event.key === 'ArrowLeft') nextIndex -= 1
    if (event.key === 'ArrowRight') nextIndex += 1
    if (event.key === 'ArrowUp') nextIndex -= 2
    if (event.key === 'ArrowDown') nextIndex += 2

    if (event.key === 'ArrowUp' && nextIndex < 0) {
      event.preventDefault()
      event.currentTarget
        .closest<HTMLElement>('[data-slot="dialog-content"]')
        ?.querySelector<HTMLInputElement>('[data-snippet-search]')
        ?.focus()
      return
    }
    if (nextIndex === currentIndex || nextIndex < 0 || nextIndex >= selectableDefinitions.length)
      return

    event.preventDefault()
    const dialogContent: HTMLElement | null = event.currentTarget.closest<HTMLElement>(
      '[data-slot="dialog-content"]'
    )
    if (dialogContent) focusDefinition(dialogContent, selectableDefinitions[nextIndex].type)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={cn(
          'max-h-[80vh] max-w-[640px] overflow-hidden select-none',
          desktopRuntime ? 'grid-rows-[auto_auto_minmax(0,1fr)]' : 'grid-rows-[auto_minmax(0,1fr)]'
        )}
        onOpenAutoFocus={(event: Event): void => {
          if (!desktopRuntime) return
          event.preventDefault()
          searchInputRef.current?.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('editor.addSnippet')}</DialogTitle>
          <DialogDescription>{t('editor.addDialogDescription')}</DialogDescription>
        </DialogHeader>
        {desktopRuntime ? (
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              data-snippet-search
              aria-label={t('editor.searchAddableSnippets')}
              placeholder={t('editor.searchAddableSnippets')}
              value={query}
              className="h-9 pl-8 text-sm"
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setQuery(event.currentTarget.value)
              }
              onKeyDown={handleSearchKeyDown}
            />
          </div>
        ) : null}
        <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain pr-1 scrollbar-thin scrollbar-thumb-muted-foreground/25 scrollbar-track-transparent">
          {categories.length > 0 || filteredExtensionTemplates.length > 0 ? (
            <>
              {categories.map((category: string): JSX.Element => {
                const definitions: readonly BuiltinSnippetDefinition[] = filteredDefinitions.filter(
                  (definition): boolean => definition.category === category
                )
                return (
                  <section key={category}>
                    <p className="mb-2 text-xs font-medium text-muted-foreground">
                      {localizeSnippetCategory(definitions[0].category)}
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {definitions.map((definition): JSX.Element => {
                        const presentation: NodePresentation = NODE_PRESENTATIONS[definition.type]
                        const Icon: LucideIcon = presentation.icon
                        const missingAssetKinds: StoryAssetKind[] = missingAssetKindsFor(definition)
                        const unavailableMessage: string = missingAssetKinds
                          .map((kind: StoryAssetKind): string => localizeAssetKind(kind))
                          .join('、')
                        return (
                          <button
                            key={definition.type}
                            type="button"
                            data-snippet-option={definition.type}
                            data-tour={definition.type === 'Talk' ? 'editor-add-talk' : undefined}
                            className="flex min-w-0 items-center gap-3 rounded-md border p-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent"
                            disabled={missingAssetKinds.length > 0}
                            title={
                              missingAssetKinds.length > 0
                                ? t('editor.addRequiredAssets', { kinds: unavailableMessage })
                                : undefined
                            }
                            onClick={(): void => onAdd(definition.type)}
                            onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>): void =>
                              handleDefinitionKeyDown(event, definition.type)
                            }
                          >
                            <span
                              className={cn(
                                'flex size-8 shrink-0 items-center justify-center rounded-sm',
                                TONE_CLASS_NAMES[presentation.tone]
                              )}
                            >
                              <Icon className="size-4" />
                            </span>
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-medium">
                                {definition.label}
                              </span>
                              <span className="mt-0.5 block text-xs leading-4 text-muted-foreground">
                                {missingAssetKinds.length > 0
                                  ? t('editor.requiresAssets', { kinds: unavailableMessage })
                                  : localizeSnippetDescription(definition)}
                              </span>
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </section>
                )
              })}
              {filteredExtensionTemplates.length > 0 && onAddExtensionSnippet ? (
                <section key="extensions">
                  <p className="mb-2 text-xs font-medium text-muted-foreground">
                    {t('extensions.snippetCategory')}
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {filteredExtensionTemplates.map(
                      (template: RegisteredSnippetTemplate): JSX.Element => (
                        <button
                          key={template.id}
                          type="button"
                          className="flex min-w-0 items-center gap-3 rounded-md border p-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
                          onClick={(): void => onAddExtensionSnippet(template)}
                        >
                          <span
                            className={cn(
                              'flex size-8 shrink-0 items-center justify-center rounded-sm',
                              TONE_CLASS_NAMES.parallel
                            )}
                          >
                            <Puzzle className="size-4" />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">
                              {template.label}
                            </span>
                            <span className="mt-0.5 block truncate text-xs leading-4 text-muted-foreground">
                              {template.description || template.extensionId}
                            </span>
                          </span>
                        </button>
                      )
                    )}
                  </div>
                </section>
              ) : null}
            </>
          ) : (
            <p className="py-8 text-center text-sm text-muted-foreground">
              {t('editor.noMatchingSnippets')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
