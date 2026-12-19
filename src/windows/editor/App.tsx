import type { ChangeEvent, JSX } from 'react'
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState
} from 'react'
import { open as openFileDialog, save as saveFileDialog } from '@/lib/dialog'
import {
  getCurrentWindow,
  type CloseRequestedEvent,
  type Window as TauriWindow
} from '@tauri-apps/api/window'
import {
  ArrowLeft,
  CirclePlay,
  Clapperboard,
  Ellipsis,
  Film,
  LoaderCircle,
  Package,
  Play,
  Redo2,
  Save,
  Search,
  Undo2
} from 'lucide-react'
import { useIsLandscapeViewport, useViewportMode, type ViewportMode } from '@/hooks/useViewportMode'
import { closeEditorWindow } from '@/windows/api'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/AlertDialog'
import { Button } from '@/components/ui/Button'
import { VideoExportDialog, type VideoExportProjectData } from '@/components/VideoExportDialog'
import { Toast, type ToastVariant } from '@/components/ui/Toast'
import { Input } from '@/components/ui/Input'
import { cn } from '@/lib/style'
import {
  ExtensionSlot,
  extensionHost,
  EXTENSION_ASSETS_CHANGED_BROWSER_EVENT,
  type MissingExtensionRequirement,
  type RegisteredSnippetTemplate
} from '@/extensions'
import { isMobileRuntime } from '@/lib/platform'
import { describeError as describeLogError, logger } from '@/lib/logger'
import type { ImportedModelResult, ModelRegistry } from '@/modelRegistry/schema'
import { getModelRegistry, importGlobalModel } from '@/modelRegistry/api'
import {
  deleteProjectAsset,
  getProjectAssetReferences,
  getProjectAssets,
  getProjectMetadata,
  getProjectPath,
  importProjectAsset,
  registerProjectModel,
  renameProjectAsset
} from '@/project/api'
import type {
  BackgroundAsset,
  EffectAsset,
  EffectPlacement,
  ModelAsset,
  ProjectAssetKind,
  ProjectAssetMutationResult,
  ProjectAssetReference,
  ProjectAssets,
  VoiceAsset
} from '@/project/assets'
import type { ProjectMetadata } from '@/project/metadata'
import { exportProjectArchive } from '@/project/archive'
import { getSettings } from '@/settings/api'
import { matchesShortcut, normalizeShortcutSettings } from '@/settings/shortcuts'
import type { AppSettings, ShortcutSettings } from '@/settings/types'
import { getProjectStory } from '@/story/api'
import { normalizeStoryIds, type StoryData } from '@/story'
import { getDataPath } from '@/workspace/api'
import { openPlayerWindow } from '@/windows/api'
import { useWindowProjectName } from '@/windows/useWindowProjectName'
import {
  filterTreeNodes,
  flattenTreeNodes,
  formatNodePath,
  type EditorAssetSelection,
  type FlatTreeNode
} from './editorCatalog'
import { EditorAssetInspector, EditorInspector } from './EditorInspector'
import { AssetPreviewPane } from './AssetPreviewPane'
import { EditorMoreSheet } from './EditorMoreSheet'
import { EditorPreview, type EditorPreviewInput } from './EditorPreview'
import { EditorSidebar, type EditorSidebarTab } from './EditorSidebar'
import { useEditorPersistence } from './useEditorPersistence'
import {
  AssetDeleteDialog,
  EditorStateMessage,
  ModelRegistrationDialog,
  ProjectSwitchDialog,
  type AssetDeletePrompt
} from './EditorDialogs'
import {
  createDocumentHistory,
  countSnippetSubtree,
  duplicateSnippetSubtree,
  duplicateSnippetSubtrees,
  editorHistoryReducer,
  findAssetReferences,
  findEditorNode,
  findEditorNodePath,
  insertNewSnippet,
  normalizeSnippetRoots,
  removeSnippetSubtrees,
  repairLegacyAssetDefaults,
  renameAssetReferences,
  selectionAfterRemoval,
  storiesEqual,
  type AddableSnippetType,
  type EditorNode,
  type EditorStory
} from './editorDocument'
import {
  applySelection,
  clearMultiSelection,
  EMPTY_SELECTION,
  pruneSelection,
  selectMany,
  selectOnly,
  type SelectionState,
  type SelectMode
} from './editorSelection'
import {
  collectSnippetIdsInDocumentOrder,
  moveSnippetSubtrees,
  type SnippetDropPlacement
} from './editorTree'
import { localizeAssetKind } from './editorLocalization'
import { EditorProductTour } from '@/onboarding/EditorProductTour'
import { GestureProductTour } from '@/onboarding/GestureProductTour'
import { isTourDue, normalizeOnboardingSettings } from '@/onboarding/types'
import { useTranslation } from 'react-i18next'
import { i18n } from '@/i18n'

type LoadedEditorProject = {
  metadata: ProjectMetadata
  story: StoryData
  previewInput: EditorPreviewInput
}

type LoadState =
  | { status: 'idle' | 'loading'; error?: never }
  | { status: 'ready'; error?: never }
  | { status: 'error'; error: string }

type EditorNotice = {
  id: number
  message: string
  variant: ToastVariant
}

const EMPTY_ASSETS: ProjectAssets = {
  models: {},
  backgrounds: {},
  voices: {},
  effects: {}
}

const INITIAL_STORY: EditorStory = createDocumentHistory({ version: 1, snippets: [] }).present

export default function App({
  settings,
  onCompleteEditorTour,
  onCompleteGestureTour,
  preferredProjectName = null,
  embedInShell = false
}: {
  settings: AppSettings | null
  onCompleteEditorTour: () => void
  onCompleteGestureTour: () => void
  preferredProjectName?: string | null
  embedInShell?: boolean
}): JSX.Element {
  const { t } = useTranslation()
  const requestedProjectName = useWindowProjectName(preferredProjectName)
  const viewportMode: ViewportMode = useViewportMode()
  const landscapeViewport: boolean = useIsLandscapeViewport()
  const mobileLandscapeLayout: boolean = isMobileRuntime() && landscapeViewport
  const [mobileBottomTab, setMobileBottomTab] = useState<'outline' | 'properties'>('outline')
  const [moreSheetOpen, setMoreSheetOpen] = useState<boolean>(false)
  const [phoneSearchOpen, setPhoneSearchOpen] = useState<boolean>(false)
  // The panel below the tabs swaps one render behind the tab indicator, so mounting a heavy
  // panel does not delay the indicator's first frame.
  const phonePanel: 'outline' | 'properties' = useDeferredValue(mobileBottomTab)
  // Whether the editor tour was already done when the settings arrived. Someone who has just
  // finished it gets the gesture tour the next time, so it does not interrupt the first preview.
  const [editorTourDoneOnLoad, setEditorTourDoneOnLoad] = useState<boolean | null>(null)
  useEffect((): void => {
    if (settings === null || editorTourDoneOnLoad !== null) return
    setEditorTourDoneOnLoad(!isTourDue(normalizeOnboardingSettings(settings.onboarding), 'editor'))
  }, [settings, editorTourDoneOnLoad])

  const [history, dispatchHistory] = useReducer(
    editorHistoryReducer,
    createDocumentHistory(INITIAL_STORY)
  )
  const [activeProjectName, setActiveProjectName] = useState<string | null>(null)
  const [loadedProject, setLoadedProject] = useState<LoadedEditorProject | null>(null)
  const [loadState, setLoadState] = useState<LoadState>({ status: 'idle' })
  const [selection, setSelection] = useState<SelectionState>(EMPTY_SELECTION)
  const selectedNodeId: string | null = selection.primary
  const selectedNodeIds: readonly string[] = selection.ids
  const multiSelectActive: boolean = selection.multi
  const [activePanel, setActivePanel] = useState<EditorSidebarTab>('story')
  const [searchQuery, setSearchQuery] = useState<string>('')
  const [expandedParallelIds, setExpandedParallelIds] = useState<ReadonlySet<string>>(
    (): ReadonlySet<string> => new Set()
  )
  const [selectedAsset, setSelectedAsset] = useState<EditorAssetSelection | null>(null)
  const [addDialogOpen, setAddDialogOpen] = useState<boolean>(false)
  const [deleteSnippetId, setDeleteSnippetId] = useState<string | null>(null)
  const [assetDeletePrompt, setAssetDeletePrompt] = useState<AssetDeletePrompt | null>(null)
  const [pendingProjectName, setPendingProjectName] = useState<string | null>(null)
  const [projectSwitchNeedsDecision, setProjectSwitchNeedsDecision] = useState<boolean>(false)
  const [previewRequest, setPreviewRequest] = useState<number>(0)
  const [previewTargetNodeId, setPreviewTargetNodeId] = useState<string | null>(null)
  const [pauseAfterPreviewTarget, setPauseAfterPreviewTarget] = useState<boolean>(false)
  const [activeSnippetIds, setActiveSnippetIds] = useState<ReadonlySet<string>>(
    (): ReadonlySet<string> => new Set()
  )
  const [exportingProject, setExportingProject] = useState<boolean>(false)
  const [editorNotice, setEditorNotice] = useState<EditorNotice | null>(null)
  const [registerModelOpen, setRegisterModelOpen] = useState<boolean>(false)
  const [videoExportOpen, setVideoExportOpen] = useState<boolean>(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const inputMergeTimerRef = useRef<number | null>(null)
  const blockedSwitchProjectRef = useRef<string | null>(null)
  const projectSwitchAttemptRef = useRef<string | null>(null)
  const loadedProjectRef = useRef<LoadedEditorProject | null>(null)
  const allowWindowCloseRef = useRef<boolean>(false)
  const flushEditorWritesRef = useRef<() => Promise<boolean>>(
    (): Promise<boolean> => Promise.resolve(true)
  )
  const canManualSaveRef = useRef<boolean>(false)
  const story: EditorStory = history.present
  const loadedProjectName: string | null = loadedProject?.previewInput.projectName ?? null
  const isDirty: boolean = !storiesEqual(history.present, history.saved)
  const persistence = useEditorPersistence({
    projectName: loadedProjectName,
    story,
    assets: loadedProject?.previewInput.assets ?? EMPTY_ASSETS,
    isDirty,
    activeMergeKey: history.activeMergeKey,
    dispatchHistory,
    setActionError
  })
  const {
    assetsRef,
    storyRef,
    savingStory,
    savingAssets,
    assetWritePending,
    storySaveStatus,
    storySaveError,
    setStorySaveError,
    projectMutationInProgress,
    beginStorySaveSessionRef,
    runProjectMutation
  } = persistence
  const runProjectMutationRef = useRef(runProjectMutation)
  runProjectMutationRef.current = runProjectMutation
  const adoptExternalAssetsRef = useRef(persistence.adoptExternalAssets)
  adoptExternalAssetsRef.current = persistence.adoptExternalAssets
  const renameAssetAndSyncRef = useRef(renameAssetAndSync)
  renameAssetAndSyncRef.current = renameAssetAndSync
  loadedProjectRef.current = loadedProject
  const editorSaving: boolean = savingStory || savingAssets || projectMutationInProgress
  const canManualSave: boolean =
    !editorSaving && (isDirty || storySaveStatus === 'error' || assetWritePending)
  const saveButtonTitle: string = editorSaving
    ? t('editor.saving')
    : storySaveStatus === 'error'
      ? t('editor.saveFailedRetry')
      : isDirty || assetWritePending
        ? t('editor.saveNow')
        : t('editor.saved')
  const visibleError: string | null = storySaveError ?? actionError
  const selectedNode = findEditorNode(story, selectedNodeId)
  const previewTargetNode: ReturnType<typeof findEditorNode> = findEditorNode(
    story,
    previewTargetNodeId
  )
  const selectedNodePath = findEditorNodePath(story, selectedNodeId)
  const displayedNodePath: string = formatNodePath(selectedNodePath ?? [])
  const deleteSnippetNode = findEditorNode(story, deleteSnippetId)
  // What the dialog is about: the outermost snippets of the selection, since a selected Parallel
  // snippet and its selected child are removed as one.
  const deleteRoots: readonly EditorNode[] = deleteSnippetNode
    ? normalizeSnippetRoots(story, snippetsToDelete(deleteSnippetNode.id))
    : []
  const deleteNestedCount: number = deleteRoots.reduce(
    (count: number, root: EditorNode): number => count + countSnippetSubtree(root) - 1,
    0
  )
  const treeNodes: readonly FlatTreeNode[] = useMemo(
    (): readonly FlatTreeNode[] =>
      filterTreeNodes(flattenTreeNodes(story, expandedParallelIds), searchQuery),
    [expandedParallelIds, searchQuery, story]
  )
  const visibleNodeIds: readonly string[] = useMemo(
    (): readonly string[] => treeNodes.map((flatNode: FlatTreeNode): string => flatNode.node.id),
    [treeNodes]
  )
  const selectedIdSet: ReadonlySet<string> = useMemo(
    (): ReadonlySet<string> => new Set(selection.ids),
    [selection.ids]
  )
  const selectedNodes: readonly EditorNode[] = useMemo(
    (): readonly EditorNode[] =>
      selection.ids.flatMap((id: string): EditorNode[] => {
        const node: EditorNode | null = findEditorNode(story, id)
        return node ? [node] : []
      }),
    [selection.ids, story]
  )
  const previewInput: EditorPreviewInput | null = useMemo(
    (): EditorPreviewInput | null => loadedProject?.previewInput ?? null,
    [loadedProject?.previewInput]
  )
  const editorShortcuts: ShortcutSettings['editor'] = useMemo(
    (): ShortcutSettings['editor'] => normalizeShortcutSettings(settings?.shortcuts).editor,
    [settings?.shortcuts]
  )

  useEffect((): (() => void) => {
    const onAssetsChanged = (event: Event): void => {
      const detail = (event as CustomEvent<{ projectName: string; assets: ProjectAssets }>).detail
      if (!detail || activeProjectName !== detail.projectName) return
      adoptExternalAssetsRef.current(detail.projectName, detail.assets)
      setLoadedProject((current: LoadedEditorProject | null): LoadedEditorProject | null =>
        current && activeProjectName === detail.projectName
          ? { ...current, previewInput: { ...current.previewInput, assets: detail.assets } }
          : current
      )
    }
    window.addEventListener(EXTENSION_ASSETS_CHANGED_BROWSER_EVENT, onAssetsChanged)
    return (): void =>
      window.removeEventListener(EXTENSION_ASSETS_CHANGED_BROWSER_EVENT, onAssetsChanged)
  }, [activeProjectName])

  useEffect((): (() => void) => {
    const disposeEditor = extensionHost.setEditorBridge({
      getStory: (): EditorStory | null => (loadedProjectRef.current ? storyRef.current : null),
      getSelection: () => {
        const currentStory: EditorStory | null = loadedProjectRef.current ? storyRef.current : null
        const node = currentStory ? findEditorNode(currentStory, selectedNodeId) : null
        return { snippetId: node ? selectedNodeId : null, snippet: node }
      },
      getSelectedSnippetIds: (): readonly string[] => [...selection.ids],
      selectSnippets: (snippetIds: readonly string[]): void => {
        const validIds: ReadonlySet<string> = new Set(
          collectSnippetIdsInDocumentOrder(storyRef.current)
        )
        const uniqueValidIds: string[] = [...new Set(snippetIds)].filter((id: string): boolean =>
          validIds.has(id)
        )
        setSelection(selectMany(uniqueValidIds))
      },
      flushWrites: (): Promise<boolean> => flushEditorWritesRef.current(),
      runProjectMutation: <TResult,>(mutation: () => Promise<TResult>): Promise<TResult> =>
        runProjectMutationRef.current(mutation),
      renameAsset: (
        projectName: string,
        kind: ProjectAssetKind,
        oldKey: string,
        newKey: string
      ): Promise<ProjectAssets> => renameAssetAndSyncRef.current(projectName, kind, oldKey, newKey),
      commitStory: (nextStory: EditorStory): void => {
        dispatchHistory({ type: 'commit', story: nextStory })
      },
      selectSnippet: (snippetId: string | null): void => {
        setSelection(selectOnly(snippetId))
      }
    })
    return (): void => {
      disposeEditor()
    }
  }, [selectedNodeId, selection.ids, storyRef])

  useEffect((): void => {
    if (!loadedProject) {
      extensionHost.setProjectContext(null)
      return
    }
    extensionHost.setProjectContext({
      name: loadedProject.previewInput.projectName,
      path: loadedProject.previewInput.projectPath,
      metadata: loadedProject.metadata,
      assets: loadedProject.previewInput.assets,
      modelRegistry: loadedProject.previewInput.modelRegistry
    })
    const missing: MissingExtensionRequirement[] = extensionHost.checkProjectRequirements(
      loadedProject.metadata.requires
    )
    if (missing.length > 0) {
      const list: string = missing
        .map(
          (item: MissingExtensionRequirement): string =>
            `${item.requirement.id}@${item.requirement.range}`
        )
        .join(', ')
      setEditorNotice({
        id: Date.now(),
        message: t('extensions.missingProjectRequirements', { list }),
        variant: 'error'
      })
    }
  }, [loadedProject, t])

  useEffect((): void => {
    if (!loadedProjectName) return
    extensionHost.notifyStoryChanged(loadedProjectName, story)
  }, [loadedProjectName, story])

  useEffect((): void => {
    extensionHost.notifySelectionChanged(loadedProjectName, selectedNodeId, selectedNode)
  }, [loadedProjectName, selectedNodeId, selectedNode])

  useLayoutEffect((): void => {
    canManualSaveRef.current = canManualSave
  }, [canManualSave])

  useEffect((): (() => void) => {
    return (): void => {
      if (inputMergeTimerRef.current !== null) {
        window.clearTimeout(inputMergeTimerRef.current)
      }
    }
  }, [])

  useEffect((): (() => void) => {
    function runEditorShortcut(event: KeyboardEvent): void {
      if (videoExportOpen) return
      if (matchesShortcut(event, editorShortcuts.save)) {
        event.preventDefault()
        if (canManualSaveRef.current) void flushEditorWritesRef.current()
        return
      }
      if (matchesShortcut(event, editorShortcuts.undo)) {
        event.preventDefault()
        dispatchHistory({ type: 'undo' })
        return
      }
      if (matchesShortcut(event, editorShortcuts.redo)) {
        event.preventDefault()
        dispatchHistory({ type: 'redo' })
      }
    }

    window.addEventListener('keydown', runEditorShortcut, true)
    return (): void => window.removeEventListener('keydown', runEditorShortcut, true)
  }, [editorShortcuts, videoExportOpen])

  // Escape drops a multi-selection down to one snippet. Dialogs and text fields get the key first.
  const hasMultiSelection: boolean = selection.ids.length > 1 || selection.multi
  useEffect((): (() => void) | undefined => {
    if (!hasMultiSelection) return undefined

    function clearOnEscape(event: KeyboardEvent): void {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      if (isTextEntryTarget(event.target)) return
      event.preventDefault()
      setSelection(clearMultiSelection)
    }

    window.addEventListener('keydown', clearOnEscape)
    return (): void => window.removeEventListener('keydown', clearOnEscape)
  }, [hasMultiSelection])

  useEffect((): (() => void) | undefined => {
    if (embedInShell) return undefined

    const currentWindow: TauriWindow = getCurrentWindow()
    let unlisten: (() => void) | null = null
    let disposed: boolean = false

    void currentWindow
      .onCloseRequested(async (event: CloseRequestedEvent): Promise<void> => {
        if (allowWindowCloseRef.current || !loadedProjectRef.current) return

        event.preventDefault()
        const saved: boolean = await flushEditorWritesRef.current()
        if (!saved) return

        allowWindowCloseRef.current = true
        try {
          await currentWindow.destroy()
        } catch (error: unknown) {
          allowWindowCloseRef.current = false
          setActionError(describeError(error, t('editor.closeEditorFailed')))
          logger.error('editor.window_close_failed', {
            error: describeLogError(error)
          })
        }
      })
      .then((listener: () => void): void => {
        if (disposed) listener()
        else unlisten = listener
      })

    return (): void => {
      disposed = true
      unlisten?.()
    }
  }, [embedInShell, t])

  useEffect((): void => {
    if (!requestedProjectName || requestedProjectName === activeProjectName) return
    if (
      blockedSwitchProjectRef.current &&
      blockedSwitchProjectRef.current !== requestedProjectName
    ) {
      blockedSwitchProjectRef.current = null
    }
    if (blockedSwitchProjectRef.current === requestedProjectName) return

    if (activeProjectName && loadedProject) {
      if (projectSwitchAttemptRef.current === requestedProjectName) return
      projectSwitchAttemptRef.current = requestedProjectName
      setPendingProjectName(requestedProjectName)
      setProjectSwitchNeedsDecision(false)
      void flushEditorWritesRef.current().then((saved: boolean): void => {
        if (projectSwitchAttemptRef.current !== requestedProjectName) return
        if (!saved) {
          setProjectSwitchNeedsDecision(true)
          return
        }
        projectSwitchAttemptRef.current = null
        setPendingProjectName(null)
        setActiveProjectName(requestedProjectName)
      })
      return
    }

    setActiveProjectName(requestedProjectName)
  }, [activeProjectName, loadedProject, requestedProjectName])

  useEffect((): (() => void) | undefined => {
    if (!activeProjectName) return undefined

    let cancelled = false
    const startedAt: number = performance.now()
    setLoadState({ status: 'loading' })
    setLoadedProject(null)
    setActionError(null)
    logger.info('editor.project_load_started', { projectName: activeProjectName })

    void loadEditorProject(activeProjectName)
      .then((project: LoadedEditorProject): void => {
        if (cancelled) return
        const nextHistory = createDocumentHistory(project.story)
        beginStorySaveSessionRef.current(project.previewInput.projectName, nextHistory.present)
        dispatchHistory({ type: 'load', story: nextHistory.present })
        setLoadedProject(project)
        setSelection(selectOnly(nextHistory.present.snippets[0]?.id ?? null))
        setActiveSnippetIds(new Set())
        setPreviewTargetNodeId(null)
        setPauseAfterPreviewTarget(false)
        setSelectedAsset(firstAssetSelection(project.previewInput.assets))
        setExpandedParallelIds(collectParallelIds(nextHistory.present))
        setSearchQuery('')
        setActivePanel('story')
        setStorySaveError(null)
        setLoadState({ status: 'ready' })
        logger.info('editor.project_load_completed', {
          projectName: activeProjectName,
          durationMs: Math.round(performance.now() - startedAt),
          snippetCount: nextHistory.present.snippets.length,
          modelCount: Object.keys(project.previewInput.assets.models).length,
          backgroundCount: Object.keys(project.previewInput.assets.backgrounds).length,
          voiceCount: Object.keys(project.previewInput.assets.voices).length
        })
      })
      .catch((error: unknown): void => {
        if (cancelled) return
        logger.error('editor.project_load_failed', {
          projectName: activeProjectName,
          durationMs: Math.round(performance.now() - startedAt),
          error: describeLogError(error)
        })
        setLoadState({
          status: 'error',
          error: describeError(error, t('editor.loadProjectFailed'))
        })
      })

    return (): void => {
      cancelled = true
    }
  }, [activeProjectName, beginStorySaveSessionRef, setStorySaveError, t])

  // Undo, redo and edits from extensions can remove snippets that are selected.
  useEffect((): void => {
    const validIds: ReadonlySet<string> = new Set(collectSnippetIdsInDocumentOrder(story))
    setSelection(
      (current: SelectionState): SelectionState =>
        pruneSelection(current, validIds, story.snippets[0]?.id ?? null)
    )
  }, [story])

  useEffect((): void => {
    if (previewTargetNodeId && !previewTargetNode) {
      setPreviewTargetNodeId(null)
    }
  }, [previewTargetNode, previewTargetNodeId])

  useEffect((): void => {
    if (!loadedProject) return
    const repairedStory: EditorStory = repairLegacyAssetDefaults(
      story,
      loadedProject.previewInput.assets
    )
    if (!storiesEqual(story, repairedStory)) {
      dispatchHistory({ type: 'commit', story: repairedStory })
    }
  }, [loadedProject, story])

  function commitStory(nextStory: EditorStory, mergeKey?: string): void {
    dispatchHistory({ type: 'commit', story: nextStory, mergeKey })
    if (!mergeKey) return
    if (inputMergeTimerRef.current !== null) window.clearTimeout(inputMergeTimerRef.current)
    inputMergeTimerRef.current = window.setTimeout((): void => {
      dispatchHistory({ type: 'flush-merge' })
      inputMergeTimerRef.current = null
    }, 550)
  }

  function requestPreview(targetNodeId: string | null, pauseAfterTarget: boolean): void {
    setActiveSnippetIds(new Set())
    setPreviewTargetNodeId(targetNodeId)
    setPauseAfterPreviewTarget(pauseAfterTarget)
    setPreviewRequest((current: number): number => current + 1)
  }

  async function playSavedProject(): Promise<void> {
    if (!loadedProject) return
    setActionError(null)
    try {
      const saved: boolean = await flushEditorWrites()
      if (!saved) return
      await openPlayerWindow(loadedProject.previewInput.projectName)
    } catch (error: unknown) {
      setActionError(describeError(error, t('editor.openPlayerFailed')))
    }
  }

  async function exportCurrentProject(): Promise<void> {
    if (!loadedProject || exportingProject) return
    const projectName: string = loadedProject.previewInput.projectName
    const destination = await saveFileDialog({
      title: t('projectArchive.chooseExport'),
      defaultPath: `${loadedProject.metadata.title}.sest`,
      filters: [{ name: t('projectArchive.fileType'), extensions: ['sest'] }]
    })
    if (!destination) return

    setExportingProject(true)
    setActionError(null)
    try {
      const saved: boolean = await flushEditorWrites()
      if (!saved) return
      await runProjectMutation(
        async (): Promise<void> => exportProjectArchive(projectName, destination)
      )
      setEditorNotice({
        id: Date.now(),
        message: t('projectArchive.exportComplete'),
        variant: 'success'
      })
    } catch (error: unknown) {
      setEditorNotice({
        id: Date.now(),
        message: t('projectArchive.exportFailed', {
          error: error instanceof Error ? error.message : String(error)
        }),
        variant: 'error'
      })
    } finally {
      setExportingProject(false)
    }
  }

  function flushEditorWrites(): Promise<boolean> {
    flushInputMerge()
    return persistence.flushEditorWrites()
  }

  function flushInputMerge(): void {
    if (inputMergeTimerRef.current !== null) {
      window.clearTimeout(inputMergeTimerRef.current)
      inputMergeTimerRef.current = null
    }
    dispatchHistory({ type: 'flush-merge' })
  }

  flushEditorWritesRef.current = flushEditorWrites

  function addSnippet(type: AddableSnippetType): void {
    try {
      const insertion = insertNewSnippet(
        story,
        type,
        selectedNode?.id ?? null,
        previewInput?.assets ?? EMPTY_ASSETS
      )
      commitStory(insertion.story)
      setSelectedNodeId(insertion.insertedId)
      setActivePanel('story')
      setAddDialogOpen(false)
    } catch (error: unknown) {
      setActionError(describeError(error, t('editor.addSnippetFailed')))
    }
  }

  function setSelectedNodeId(nodeId: string | null): void {
    setSelection(selectOnly(nodeId))
  }

  function duplicateSnippet(nodeId: string): void {
    const duplication = duplicateSnippetSubtree(story, nodeId)
    if (!duplication) return
    commitStory(duplication.story)
    setSelectedNodeId(duplication.duplicatedId)
  }

  function duplicateSelectedSnippet(): void {
    if (selectedNodeIds.length <= 1) {
      if (selectedNode) duplicateSnippet(selectedNode.id)
      return
    }
    const duplication = duplicateSnippetSubtrees(story, selectedNodeIds)
    if (!duplication) return
    commitStory(duplication.story)
    setSelection(selectMany(duplication.duplicatedIds))
  }

  /** What deleting `nodeId` removes: the whole selection when it is part of it, else just it. */
  function snippetsToDelete(nodeId: string): readonly string[] {
    return selectedNodeIds.length > 1 && selectedNodeIds.includes(nodeId)
      ? selectedNodeIds
      : [nodeId]
  }

  function deleteSelectedSnippet(): void {
    if (!deleteSnippetNode) return
    const removedIds: readonly string[] = snippetsToDelete(deleteSnippetNode.id)
    const nextSelectedId: string | null = selectionAfterRemoval(story, removedIds, selectedNodeId)
    commitStory(removeSnippetSubtrees(story, removedIds))
    // A selection that survives stays as it is, minus the removed ids, which the pruning drops.
    if (nextSelectedId !== selectedNodeId) setSelectedNodeId(nextSelectedId)
    setDeleteSnippetId(null)
  }

  function moveSnippet(
    sourceIds: readonly string[],
    targetId: string,
    placement: SnippetDropPlacement
  ): void {
    const nextStory: EditorStory | null = moveSnippetSubtrees(story, sourceIds, targetId, placement)
    if (!nextStory) return

    commitStory(nextStory)
    const movedSelection: boolean =
      sourceIds.length === selectedNodeIds.length &&
      sourceIds.every((id: string): boolean => selectedNodeIds.includes(id))
    if (!movedSelection)
      setSelection(sourceIds.length === 1 ? selectOnly(sourceIds[0]) : selectMany(sourceIds))
    if (sourceIds.length === 1) requestPreview(sourceIds[0], true)
    if (placement === 'inside') {
      setExpandedParallelIds((current: ReadonlySet<string>): ReadonlySet<string> => {
        const next: Set<string> = new Set(current)
        next.add(targetId)
        return next
      })
    }
  }

  function selectSnippet(nodeId: string, mode: SelectMode): void {
    setSelection(
      (current: SelectionState): SelectionState =>
        applySelection(current, mode, nodeId, visibleNodeIds)
    )
    if (mode === 'replace') requestPreview(nodeId, true)
  }

  function toggleParallel(nodeId: string): void {
    setExpandedParallelIds((current: ReadonlySet<string>): ReadonlySet<string> => {
      const next: Set<string> = new Set(current)
      if (next.has(nodeId)) {
        next.delete(nodeId)
      } else {
        next.add(nodeId)
      }
      return next
    })
  }

  async function importAsset(kind: Exclude<ProjectAssetKind, 'models'>): Promise<void> {
    if (!loadedProject) return
    const extensions: readonly string[] = {
      backgrounds: ['png', 'jpg', 'jpeg', 'webp'],
      voices: ['ogg', 'mp3', 'wav', 'm4a'],
      effects: ['msfx']
    }[kind]
    const sourcePath = await openFileDialog({
      multiple: false,
      title: t('editor.importAssetTitle', { kind: localizeAssetKind(kind) }),
      filters: [{ name: localizeAssetKind(kind), extensions: [...extensions] }]
    })
    if (!sourcePath || Array.isArray(sourcePath)) return

    setActionError(null)
    try {
      const saved: boolean = await flushEditorWrites()
      if (!saved) return
      await runProjectMutation(async (): Promise<void> => {
        const result: ProjectAssetMutationResult = await importProjectAsset(
          loadedProject.previewInput.projectName,
          kind,
          sourcePath
        )
        replaceAssets(result.assets)
        setSelectedAsset({ kind, key: result.key })
        setActivePanel('assets')
      })
    } catch (error: unknown) {
      const message: string = describeError(
        error,
        t('editor.importAssetFailed', { kind: localizeAssetKind(kind) })
      )
      setActionError(message)
      setEditorNotice({ id: Date.now(), message, variant: 'error' })
    }
  }

  function replaceAssets(nextAssets: ProjectAssets): void {
    persistence.setAssetsSnapshot(nextAssets)
    setLoadedProject((current: LoadedEditorProject | null): LoadedEditorProject | null =>
      current
        ? {
            ...current,
            previewInput: {
              ...current.previewInput,
              assets: nextAssets
            }
          }
        : current
    )
  }

  function replaceModelRegistry(modelRegistry: ModelRegistry): void {
    setLoadedProject((current: LoadedEditorProject | null): LoadedEditorProject | null =>
      current
        ? {
            ...current,
            previewInput: {
              ...current.previewInput,
              modelRegistry
            }
          }
        : current
    )
  }

  function updateAssets(update: (assets: ProjectAssets) => ProjectAssets): void {
    if (!loadedProject) return
    const nextAssets: ProjectAssets = update(assetsRef.current)
    const projectName: string = loadedProject.previewInput.projectName
    replaceAssets(nextAssets)
    persistence.scheduleAssetWrite(projectName, nextAssets)
  }

  function updateModelAsset(key: string, asset: ModelAsset): void {
    updateAssets(
      (assets: ProjectAssets): ProjectAssets => ({
        ...assets,
        models: { ...assets.models, [key]: asset }
      })
    )
  }

  function updateFileAsset(
    kind: Exclude<ProjectAssetKind, 'models'>,
    key: string,
    asset: BackgroundAsset | VoiceAsset | EffectAsset
  ): void {
    if (kind === 'backgrounds') {
      updateAssets(
        (assets: ProjectAssets): ProjectAssets => ({
          ...assets,
          backgrounds: { ...assets.backgrounds, [key]: asset as BackgroundAsset }
        })
      )
      return
    }
    if (kind === 'effects') {
      updateAssets(
        (assets: ProjectAssets): ProjectAssets => ({
          ...assets,
          effects: { ...assets.effects, [key]: asset as EffectAsset }
        })
      )
      return
    }
    updateAssets(
      (assets: ProjectAssets): ProjectAssets => ({
        ...assets,
        voices: { ...assets.voices, [key]: asset as VoiceAsset }
      })
    )
  }

  function saveEffectPlacement(effectKey: string, placement: EffectPlacement): void {
    const asset: EffectAsset | undefined = assetsRef.current.effects[effectKey]
    if (asset) updateFileAsset('effects', effectKey, { ...asset, placement })
  }

  async function renameAssetAndSync(
    projectName: string,
    kind: ProjectAssetKind,
    oldKey: string,
    newKey: string
  ): Promise<ProjectAssets> {
    const currentProject: LoadedEditorProject | null = loadedProjectRef.current
    if (!currentProject || currentProject.previewInput.projectName !== projectName) {
      throw new Error('The active project changed before the asset could be renamed')
    }
    const persistedBeforeRename: EditorStory =
      persistence.getLastPersistedStory() ?? storyRef.current
    const nextAssets: ProjectAssets = await renameProjectAsset(projectName, kind, oldKey, newKey)
    if (loadedProjectRef.current === currentProject) {
      const persistedRewrittenStory: EditorStory = renameAssetReferences(
        persistedBeforeRename,
        kind,
        oldKey,
        newKey
      )
      const currentRewrittenStory: EditorStory = renameAssetReferences(
        storyRef.current,
        kind,
        oldKey,
        newKey
      )
      beginStorySaveSessionRef.current(projectName, persistedRewrittenStory)
      dispatchHistory({ type: 'load', story: persistedRewrittenStory })
      if (!storiesEqual(currentRewrittenStory, persistedRewrittenStory)) {
        dispatchHistory({ type: 'commit', story: currentRewrittenStory })
      }
      replaceAssets(nextAssets)
      setSelectedAsset({ kind, key: newKey })
    }
    return nextAssets
  }

  async function renameAsset(selection: EditorAssetSelection, nextKey: string): Promise<void> {
    if (!loadedProject) return
    const projectName: string = loadedProject.previewInput.projectName
    const saved: boolean = await flushEditorWrites()
    if (!saved) return
    try {
      await runProjectMutation(
        (): Promise<ProjectAssets> =>
          renameAssetAndSync(projectName, selection.kind, selection.key, nextKey)
      )
    } catch (error: unknown) {
      setActionError(describeError(error, t('editor.renameAssetFailed')))
    }
  }

  async function requestDeleteAsset(selection: EditorAssetSelection): Promise<void> {
    if (!loadedProject) return
    const inMemoryReferences = findAssetReferences(story, selection.kind, selection.key)
    if (inMemoryReferences.length > 0) {
      setAssetDeletePrompt({
        selection,
        references: inMemoryReferences.map(
          (reference): ProjectAssetReference => ({
            snippetId: reference.snippetId,
            snippetType: reference.snippetType,
            path: t('editor.memoryStoryReference', { id: reference.snippetId.slice(0, 8) })
          })
        )
      })
      return
    }
    try {
      const saved: boolean = await flushEditorWrites()
      if (!saved) return
      const references = await getProjectAssetReferences(
        loadedProject.previewInput.projectName,
        selection.kind,
        selection.key
      )
      setAssetDeletePrompt({ selection, references })
    } catch (error: unknown) {
      setActionError(describeError(error, t('editor.inspectReferencesFailed')))
    }
  }

  async function confirmDeleteAsset(): Promise<void> {
    if (!loadedProject || !assetDeletePrompt || assetDeletePrompt.references.length > 0) return
    try {
      const saved: boolean = await flushEditorWrites()
      if (!saved) return
      await runProjectMutation(async (): Promise<void> => {
        const nextAssets: ProjectAssets = await deleteProjectAsset(
          loadedProject.previewInput.projectName,
          assetDeletePrompt.selection.kind,
          assetDeletePrompt.selection.key
        )
        replaceAssets(nextAssets)
        setSelectedAsset(firstAssetSelection(nextAssets))
        setAssetDeletePrompt(null)
      })
    } catch (error: unknown) {
      setActionError(describeError(error, t('editor.deleteAssetFailed')))
      setAssetDeletePrompt(null)
    }
  }

  async function handleProjectSwitch(action: 'save' | 'discard' | 'cancel'): Promise<void> {
    const targetProjectName: string | null = pendingProjectName
    if (!targetProjectName) return
    if (action === 'save') {
      setProjectSwitchNeedsDecision(false)
      const saved: boolean = await flushEditorWrites()
      if (!saved) {
        setProjectSwitchNeedsDecision(true)
        return
      }
    }
    if (action === 'cancel') {
      blockedSwitchProjectRef.current = targetProjectName
      projectSwitchAttemptRef.current = null
      setPendingProjectName(null)
      setProjectSwitchNeedsDecision(false)
      return
    }
    if (action === 'discard') persistence.invalidateSaveSession()
    blockedSwitchProjectRef.current = null
    projectSwitchAttemptRef.current = null
    setPendingProjectName(null)
    setProjectSwitchNeedsDecision(false)
    setActiveProjectName(targetProjectName)
  }

  function retryLoad(): void {
    if (!activeProjectName) return
    setActiveProjectName(null)
    window.setTimeout((): void => setActiveProjectName(activeProjectName), 0)
  }

  if (!requestedProjectName && !activeProjectName) {
    return <EditorStateMessage title={t('editor.noProject')} detail={t('editor.openProjectHint')} />
  }

  if (loadState.status === 'error') {
    return (
      <EditorStateMessage
        title={t('editor.projectLoadFailed')}
        detail={loadState.error}
        onRetry={retryLoad}
      />
    )
  }

  if (loadState.status === 'loading' || !loadedProject || !previewInput) {
    return (
      <EditorStateMessage
        title={t('editor.loadingProject')}
        detail={t('editor.readingProject')}
        loading
      />
    )
  }

  const phoneLayout: boolean = viewportMode === 'phone' && !mobileLandscapeLayout
  const tabletLayout: boolean = viewportMode === 'tablet' && !mobileLandscapeLayout
  const compactChrome: boolean = phoneLayout || tabletLayout || mobileLandscapeLayout
  const touchMode: boolean = isMobileRuntime()
  const sidebarNode: JSX.Element = (
    <EditorSidebar
      activePanel={activePanel}
      searchQuery={searchQuery}
      compactToolbar={phoneLayout}
      touchMode={touchMode}
      treeNodes={treeNodes}
      selectedNodeId={selectedNode?.id ?? null}
      selectedNodeIds={selectedIdSet}
      multiSelectActive={multiSelectActive}
      rangeSelect={editorShortcuts.rangeSelect}
      activeSnippetIds={activeSnippetIds}
      expandedParallelIds={expandedParallelIds}
      assets={previewInput.assets}
      selectedAsset={selectedAsset}
      addDialogOpen={addDialogOpen}
      projectPath={previewInput.projectPath}
      onActivePanelChange={setActivePanel}
      onSearchQueryChange={setSearchQuery}
      onSelectNode={(nodeId: string, mode: SelectMode): void => {
        selectSnippet(nodeId, mode)
        setActivePanel('story')
      }}
      onContextSelectSnippet={(nodeId: string): void => {
        if (!selectedIdSet.has(nodeId)) setSelectedNodeId(nodeId)
        setActivePanel('story')
      }}
      onEditSnippet={
        phoneLayout
          ? (nodeId: string): void => {
              setSelectedNodeId(nodeId)
              setActivePanel('story')
              setMobileBottomTab('properties')
            }
          : undefined
      }
      onPreviewSnippet={(nodeId: string): void => {
        if (!selectedIdSet.has(nodeId)) setSelectedNodeId(nodeId)
        setActivePanel('story')
        requestPreview(nodeId, false)
      }}
      onDuplicateSnippet={(nodeId: string): void => {
        if (selectedNodeIds.length > 1 && selectedIdSet.has(nodeId)) {
          duplicateSelectedSnippet()
        } else {
          duplicateSnippet(nodeId)
        }
      }}
      onDeleteSnippet={(nodeId: string): void => {
        if (!selectedIdSet.has(nodeId)) setSelectedNodeId(nodeId)
        setDeleteSnippetId(nodeId)
      }}
      onClearSelection={(): void => setSelection(clearMultiSelection)}
      onToggleParallel={toggleParallel}
      onMoveSnippet={moveSnippet}
      onSelectAsset={(selection: EditorAssetSelection): void => {
        setSelectedAsset(selection)
        setActivePanel('assets')
        if (phoneLayout) setMobileBottomTab('properties')
      }}
      onAddDialogOpenChange={setAddDialogOpen}
      onAddSnippet={addSnippet}
      onAddExtensionSnippet={(template: RegisteredSnippetTemplate): void => {
        const nextSnippet = normalizeStoryIds({
          version: 1,
          snippets: [
            {
              type: 'ext',
              delay: 0,
              extension: template.extensionId,
              name: template.name,
              data: structuredClone(template.defaultData)
            }
          ]
        }).snippets[0]
        const nextStory: EditorStory = {
          ...story,
          snippets: [...story.snippets, nextSnippet]
        }
        commitStory(nextStory)
        setSelectedNodeId(nextSnippet.id)
        setAddDialogOpen(false)
      }}
      onImportAsset={(kind: Exclude<ProjectAssetKind, 'models'>): void => {
        void importAsset(kind)
      }}
      onRegisterModel={(): void => setRegisterModelOpen(true)}
    />
  )

  const inspectorNode: JSX.Element =
    activePanel === 'assets' ? (
      <EditorAssetInspector
        assets={previewInput.assets}
        selectedAsset={selectedAsset}
        onModelChange={updateModelAsset}
        onFileAssetChange={updateFileAsset}
        onRename={(selection: EditorAssetSelection, key: string): void => {
          void renameAsset(selection, key)
        }}
        onDelete={(selection: EditorAssetSelection): void => {
          void requestDeleteAsset(selection)
        }}
      />
    ) : (
      <EditorInspector
        story={story}
        selectedNode={selectedNode}
        selectedNodes={selectedNodes}
        selectedNodePath={displayedNodePath}
        assets={previewInput.assets}
        modelRegistry={previewInput.modelRegistry}
        onStoryChange={commitStory}
        onInputBlur={flushInputMerge}
        onSaveEffectPlacement={saveEffectPlacement}
        onDuplicate={duplicateSelectedSnippet}
        onDelete={(): void => setDeleteSnippetId(selectedNode?.id ?? selectedNodeIds[0] ?? null)}
      />
    )

  const assetPreviewSelection: EditorAssetSelection | null =
    activePanel === 'assets' &&
    selectedAsset &&
    selectedAsset.kind !== 'voices' &&
    selectedAsset.kind !== 'effects'
      ? selectedAsset
      : null

  // The stage preview stays mounted underneath so playback state survives browsing assets.
  const previewNode: JSX.Element = (
    <div className="relative h-full min-h-0 w-full">
      <div className="h-full min-h-0" inert={assetPreviewSelection !== null}>
        <EditorPreview
          input={previewInput}
          story={story}
          previewRequest={previewRequest}
          previewTargetNodeId={previewTargetNode?.id ?? null}
          pauseAfterPreviewTarget={pauseAfterPreviewTarget}
          onActiveSnippetIdsChange={setActiveSnippetIds}
          onPreviewFromBeginning={(): void => requestPreview(null, false)}
          compact={compactChrome}
          suspended={videoExportOpen}
        />
      </div>
      {assetPreviewSelection ? (
        <AssetPreviewPane
          selection={assetPreviewSelection}
          input={previewInput}
          compact={compactChrome}
          onClose={(): void => setActivePanel('story')}
        />
      ) : null}
    </div>
  )

  const historyButtons: JSX.Element = (
    <>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-9"
        aria-label={t('common.undo')}
        title={t('common.undo')}
        disabled={history.past.length === 0}
        onClick={(): void => dispatchHistory({ type: 'undo' })}
      >
        <Undo2 className="size-4" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-9"
        aria-label={t('common.redo')}
        title={t('common.redo')}
        disabled={history.future.length === 0}
        onClick={(): void => dispatchHistory({ type: 'redo' })}
      >
        <Redo2 className="size-4" />
      </Button>
    </>
  )
  const phoneSaveFailed: boolean = phoneLayout && storySaveStatus === 'error'
  const phoneTab: EditorSidebarTab | 'properties' =
    mobileBottomTab === 'properties' ? 'properties' : activePanel
  const phoneTabs: ReadonlyArray<{ value: EditorSidebarTab | 'properties'; label: string }> = [
    { value: 'story', label: t('editor.story') },
    { value: 'assets', label: t('editor.assets') },
    { value: 'properties', label: t('editor.properties') }
  ]
  const searchLabel: string =
    activePanel === 'story' ? t('editor.searchSnippets') : t('editor.searchAssets')

  function selectPhoneTab(tab: EditorSidebarTab | 'properties'): void {
    if (tab === 'properties') {
      setMobileBottomTab('properties')
      return
    }
    setActivePanel(tab)
    setMobileBottomTab('outline')
  }

  function closePhoneSearch(): void {
    setPhoneSearchOpen(false)
    setSearchQuery('')
  }

  return (
    <main
      className={cn(
        'flex min-w-0 flex-col overflow-hidden bg-background text-foreground',
        embedInShell ? 'h-full' : 'h-screen'
      )}
    >
      <header
        className={cn(
          'flex shrink-0 items-center border-b bg-background px-2 sm:px-3',
          phoneLayout && 'px-2',
          embedInShell && phoneLayout
            ? 'pt-[env(safe-area-inset-top)]'
            : embedInShell
              ? 'h-[calc(52px+env(safe-area-inset-top))] pt-[env(safe-area-inset-top)]'
              : phoneLayout
                ? undefined
                : 'h-[52px]'
        )}
      >
        <div
          className={cn('flex min-w-0 items-center gap-1.5 sm:gap-2', phoneLayout && 'h-11 flex-1')}
        >
          {embedInShell ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9 shrink-0"
              aria-label={t('common.back')}
              title={t('common.back')}
              onClick={(): void => {
                void flushEditorWrites()
                  .then((saved: boolean): void => {
                    if (saved) void closeEditorWindow()
                  })
                  .catch((error: unknown): void => {
                    setActionError(describeError(error, t('editor.saveProjectFailed')))
                  })
              }}
            >
              <ArrowLeft className="size-4" />
            </Button>
          ) : null}
          {phoneLayout ? null : (
            <div className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground text-background">
              <Clapperboard className="size-4" />
            </div>
          )}
          <p className="min-w-0 truncate text-sm font-semibold">{loadedProject.metadata.title}</p>
          <span
            aria-label={
              phoneSaveFailed ? saveButtonTitle : isDirty ? t('editor.unsavedChanges') : undefined
            }
            className={cn(
              'size-1.5 shrink-0 rounded-full bg-amber-500 transition-opacity duration-300 ease-out',
              isDirty ? 'opacity-100' : 'opacity-0',
              phoneSaveFailed && 'bg-destructive opacity-100'
            )}
          />
        </div>

        <div
          className={cn(
            'ml-2 flex items-center gap-0.5 sm:ml-5 sm:gap-1 sm:border-l sm:pl-4',
            phoneLayout && 'hidden'
          )}
        >
          {historyButtons}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn('size-9', storySaveStatus === 'error' && 'text-destructive')}
            aria-label={saveButtonTitle}
            title={saveButtonTitle}
            disabled={!canManualSave}
            onClick={(): void => {
              void flushEditorWrites()
            }}
          >
            <Save className="size-4" />
          </Button>
        </div>

        <div
          className={cn(
            'ml-auto flex min-w-0 items-center gap-1 sm:gap-1.5',
            phoneLayout && 'h-11 shrink-0'
          )}
        >
          {visibleError && (
            <span className="hidden max-w-40 truncate text-xs text-destructive sm:inline sm:max-w-72">
              {visibleError}
            </span>
          )}
          <ExtensionSlot
            name="editor.toolbar.actions"
            projectName={loadedProjectName}
            selectedSnippetId={selectedNodeId}
            selectedSnippet={selectedNode}
          />
          {phoneLayout ? null : (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className={compactChrome ? 'size-9' : 'size-8'}
              aria-label={t('projectArchive.export')}
              title={t('projectArchive.export')}
              disabled={exportingProject || editorSaving}
              onClick={(): void => void exportCurrentProject()}
            >
              {exportingProject ? (
                <LoaderCircle className="size-4 animate-spin" />
              ) : (
                <Package className="size-4" />
              )}
            </Button>
          )}
          {phoneLayout ? null : (
            <Button
              type="button"
              variant="outline"
              size="icon"
              className={compactChrome ? 'size-9' : 'size-8'}
              aria-label={t('videoExport.exportVideo')}
              title={t('videoExport.exportVideo')}
              disabled={exportingProject || editorSaving}
              onClick={(): void => setVideoExportOpen(true)}
            >
              <Film className="size-4" />
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size={compactChrome ? 'icon' : 'sm'}
            className={compactChrome ? 'size-9' : undefined}
            data-tour="editor-preview-button"
            disabled={!selectedNode}
            aria-label={t('editor.preview')}
            title={t('editor.preview')}
            onClick={(): void => requestPreview(selectedNode?.id ?? null, false)}
          >
            <CirclePlay className="size-3.5" />
            {compactChrome ? null : t('editor.preview')}
          </Button>
          <Button
            type="button"
            size={compactChrome ? 'icon' : 'sm'}
            className={compactChrome ? 'size-9' : undefined}
            data-tour="editor-player-button"
            title={t('editor.playSavedTitle')}
            aria-label={t('editor.playSaved')}
            onClick={(): void => void playSavedProject()}
          >
            <Play className="size-3.5 fill-current" />
            {compactChrome ? null : t('editor.playSaved')}
          </Button>
          {phoneLayout ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-9"
              aria-label={t('common.moreActions')}
              title={t('common.moreActions')}
              onClick={(): void => setMoreSheetOpen(true)}
            >
              <Ellipsis className="size-4" />
            </Button>
          ) : null}
        </div>
      </header>

      {mobileLandscapeLayout ? (
        <div
          className="grid min-h-0 flex-1 grid-cols-[minmax(160px,0.8fr)_minmax(260px,1.4fr)_minmax(200px,1fr)] overflow-hidden"
          inert={projectMutationInProgress}
        >
          <div className="min-h-0 overflow-hidden border-r">{sidebarNode}</div>
          <div className="min-h-0 overflow-hidden border-r bg-black">{previewNode}</div>
          <div className="min-h-0 overflow-hidden">{inspectorNode}</div>
        </div>
      ) : phoneLayout ? (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          inert={projectMutationInProgress}
        >
          <div className="h-[calc(56.25vw+2.75rem)] max-h-[44dvh] w-full shrink-0 overflow-hidden border-b bg-black">
            {previewNode}
          </div>
          {phoneSearchOpen && mobileBottomTab === 'outline' ? (
            <div className="flex h-11 shrink-0 animate-in items-center gap-1 border-b bg-muted/25 px-2 duration-150 fade-in-0 motion-reduce:animate-none">
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-9 shrink-0"
                aria-label={t('common.back')}
                title={t('common.back')}
                onClick={closePhoneSearch}
              >
                <ArrowLeft className="size-4" />
              </Button>
              <Input
                autoFocus
                type="search"
                aria-label={searchLabel}
                placeholder={searchLabel}
                value={searchQuery}
                className="h-9 min-w-0 flex-1 bg-background text-sm"
                onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                  setSearchQuery(event.currentTarget.value)
                }
              />
            </div>
          ) : (
            <div className="flex h-11 shrink-0 animate-in items-center gap-1 border-b bg-muted/25 px-3 duration-150 fade-in-0 motion-reduce:animate-none">
              <div className="relative grid min-w-0 flex-1 grid-cols-3 gap-1 rounded-lg bg-muted p-1">
                <span
                  aria-hidden="true"
                  className="absolute inset-y-1 left-1 w-[calc((100%-1rem)/3)] rounded-md bg-background shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none"
                  style={{
                    transform: `translateX(calc(${phoneTabs.findIndex((tab: { value: EditorSidebarTab | 'properties' }): boolean => tab.value === phoneTab)} * (100% + 0.25rem)))`
                  }}
                />
                {phoneTabs.map(
                  (tab: { value: EditorSidebarTab | 'properties'; label: string }): JSX.Element => (
                    <button
                      key={tab.value}
                      type="button"
                      className={cn(
                        'relative h-9 min-w-0 truncate rounded-md px-1 text-sm font-medium transition-colors duration-200 motion-reduce:transition-none',
                        phoneTab === tab.value ? 'text-foreground' : 'text-muted-foreground'
                      )}
                      onClick={(): void => selectPhoneTab(tab.value)}
                    >
                      {tab.label}
                    </button>
                  )
                )}
              </div>
              <div className="flex shrink-0 items-center">
                <div
                  inert={mobileBottomTab !== 'outline'}
                  className={cn(
                    'shrink-0 overflow-hidden transition-[width,opacity] delay-200 duration-200 ease-out motion-reduce:transition-none motion-reduce:delay-0',
                    mobileBottomTab === 'outline' ? 'w-9 opacity-100' : 'w-0 opacity-0'
                  )}
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-9"
                    aria-label={searchLabel}
                    title={searchLabel}
                    onClick={(): void => setPhoneSearchOpen(true)}
                  >
                    <Search className="size-4" />
                  </Button>
                </div>
                {historyButtons}
              </div>
            </div>
          )}
          {/* The outline stays mounted while the properties are shown, so its scroll position and
              search state survive the tab switch. */}
          <div className="relative min-h-0 flex-1 overflow-hidden">
            <div
              inert={phonePanel !== 'outline'}
              className={cn(
                'absolute inset-0 transition-opacity duration-150 motion-reduce:transition-none [&>aside]:border-r-0',
                phonePanel === 'outline' ? 'opacity-100' : 'pointer-events-none opacity-0'
              )}
            >
              {sidebarNode}
            </div>
            {phonePanel === 'properties' ? (
              <div className="absolute inset-0 animate-in duration-150 fade-in-0 motion-reduce:animate-none [&>aside]:border-r-0">
                {inspectorNode}
              </div>
            ) : null}
          </div>
        </div>
      ) : tabletLayout ? (
        <div
          className="grid min-h-0 flex-1 grid-cols-[minmax(220px,0.9fr)_minmax(320px,1.4fr)] overflow-hidden"
          inert={projectMutationInProgress}
        >
          <div className="min-h-0 overflow-hidden border-r">{sidebarNode}</div>
          <div className="grid min-h-0 grid-rows-[minmax(240px,1.1fr)_minmax(220px,0.9fr)] overflow-hidden">
            <div className="min-h-0 overflow-hidden border-b">{previewNode}</div>
            <div className="min-h-0 overflow-hidden">{inspectorNode}</div>
          </div>
        </div>
      ) : (
        <div
          className="grid min-h-0 flex-1 grid-cols-[minmax(240px,0.86fr)_minmax(420px,1.72fr)_minmax(300px,1fr)] overflow-hidden"
          inert={projectMutationInProgress}
        >
          {sidebarNode}
          {previewNode}
          {inspectorNode}
        </div>
      )}

      <EditorProductTour
        active={
          settings !== null && isTourDue(normalizeOnboardingSettings(settings.onboarding), 'editor')
        }
        onComplete={onCompleteEditorTour}
      />
      <GestureProductTour
        active={
          touchMode &&
          settings !== null &&
          editorTourDoneOnLoad === true &&
          isTourDue(normalizeOnboardingSettings(settings.onboarding), 'gesture') &&
          story.snippets.length > 0 &&
          // The story tree is out of sight while the phone shows the properties.
          (!phoneLayout || mobileBottomTab === 'outline')
        }
        onComplete={onCompleteGestureTour}
      />

      {editorNotice && (
        <Toast
          key={editorNotice.id}
          message={editorNotice.message}
          variant={editorNotice.variant}
          closeLabel={t('common.close')}
          onDismiss={(): void => setEditorNotice(null)}
        />
      )}

      <AlertDialog
        open={deleteSnippetNode !== null}
        onOpenChange={(open: boolean): void => {
          if (!open) setDeleteSnippetId(null)
        }}
      >
        <AlertDialogContent className="select-none">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {deleteRoots.length > 1
                ? t('editor.deleteSnippetsTitle', { count: deleteRoots.length })
                : t('editor.deleteSnippetTitle', {
                    type: deleteRoots[0]?.type ?? t('editor.unknownSnippet')
                  })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {deleteRoots.length > 1
                ? deleteNestedCount > 0
                  ? t('editor.deleteSnippetsNestedBody', { nested: deleteNestedCount })
                  : t('editor.deleteSnippetsBody')
                : deleteNestedCount > 0
                  ? t('editor.deleteSnippetNested', { count: deleteNestedCount })
                  : t('editor.deleteSnippetSingle')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={deleteSelectedSnippet}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {phoneLayout ? (
        <EditorMoreSheet
          open={moreSheetOpen}
          onOpenChange={setMoreSheetOpen}
          saveLabel={saveButtonTitle}
          saveFailed={storySaveStatus === 'error'}
          canSave={canManualSave}
          onSave={(): void => {
            void flushEditorWrites()
          }}
          exporting={exportingProject}
          canExport={!exportingProject && !editorSaving}
          onExport={(): void => void exportCurrentProject()}
          onExportVideo={(): void => setVideoExportOpen(true)}
          error={visibleError}
        />
      ) : null}
      <ProjectSwitchDialog
        targetProjectName={projectSwitchNeedsDecision ? pendingProjectName : null}
        saving={editorSaving}
        onAction={handleProjectSwitch}
      />
      <AssetDeleteDialog
        prompt={assetDeletePrompt}
        onCancel={(): void => setAssetDeletePrompt(null)}
        onConfirm={confirmDeleteAsset}
      />
      <ModelRegistrationDialog
        open={registerModelOpen}
        registry={previewInput.modelRegistry}
        onOpenChange={setRegisterModelOpen}
        onRegister={async (modelId: string, key: string, name: string): Promise<void> => {
          try {
            const saved: boolean = await flushEditorWrites()
            if (!saved) throw new Error(t('editor.saveCurrentChangesFailed'))
            await runProjectMutation(async (): Promise<void> => {
              const result: ProjectAssetMutationResult = await registerProjectModel(
                previewInput.projectName,
                modelId,
                key || undefined,
                name || undefined
              )
              replaceAssets(result.assets)
              setSelectedAsset({ kind: 'models', key: result.key })
              setActivePanel('assets')
              setRegisterModelOpen(false)
            })
          } catch (error: unknown) {
            setActionError(describeError(error, t('editor.registerModelFailed')))
            throw error
          }
        }}
        onImport={async (
          sourcePath: string,
          archiveEntry: string | undefined,
          key: string,
          name: string
        ): Promise<void> => {
          try {
            const saved: boolean = await flushEditorWrites()
            if (!saved) throw new Error(t('editor.saveCurrentChangesFailed'))
            await runProjectMutation(async (): Promise<void> => {
              const imported: ImportedModelResult = await importGlobalModel(
                sourcePath,
                name || undefined,
                archiveEntry
              )
              replaceModelRegistry(imported.registry)
              const result: ProjectAssetMutationResult = await registerProjectModel(
                previewInput.projectName,
                imported.modelId,
                key || undefined,
                name || undefined
              )
              replaceAssets(result.assets)
              setSelectedAsset({ kind: 'models', key: result.key })
              setActivePanel('assets')
              setRegisterModelOpen(false)
            })
          } catch (error: unknown) {
            setActionError(describeError(error, t('editor.importModelFailed')))
            throw error
          }
        }}
      />
      {previewInput && (
        <VideoExportDialog
          open={videoExportOpen}
          onOpenChange={setVideoExportOpen}
          projectName={previewInput.projectName}
          loadProjectData={async (): Promise<VideoExportProjectData> => {
            await flushEditorWrites()
            const latestSettings: AppSettings | null = await getSettings().catch(
              (): AppSettings | null => previewInput.settings
            )
            return {
              projectName: previewInput.projectName,
              story: storyRef.current as StoryData,
              assets: assetsRef.current,
              modelRegistry: previewInput.modelRegistry,
              dataPath: previewInput.dataPath,
              projectPath: previewInput.projectPath,
              settings: latestSettings ?? previewInput.settings
            }
          }}
        />
      )}
    </main>
  )
}

async function loadEditorProject(projectName: string): Promise<LoadedEditorProject> {
  const [metadata, story, assets, modelRegistry, settings, dataPath, projectPath] =
    await Promise.all([
      getProjectMetadata(projectName),
      getProjectStory(projectName),
      getProjectAssets(projectName),
      getModelRegistry(),
      getSettings(),
      getDataPath(),
      getProjectPath(projectName)
    ])
  if (!metadata) {
    throw new Error(i18n.t('project.metadataMissing', { name: projectName }))
  }
  return {
    metadata,
    story,
    previewInput: {
      projectName,
      dataPath,
      projectPath,
      settings,
      modelRegistry,
      assets
    }
  }
}

/** Whether a key press is meant for a text field, where Escape belongs to the field. */
function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    target.isContentEditable
  )
}

function collectParallelIds(story: EditorStory): ReadonlySet<string> {
  const ids: Set<string> = new Set()
  function collect(nodes: readonly EditorStory['snippets'][number][]): void {
    for (const node of nodes) {
      if (node.type !== 'Parallel') continue
      ids.add(node.id)
      collect(node.snippets)
    }
  }
  collect(story.snippets)
  return ids
}

function firstAssetSelection(assets: ProjectAssets): EditorAssetSelection | null {
  const kinds: readonly ProjectAssetKind[] = ['backgrounds', 'models', 'voices', 'effects']
  for (const kind of kinds) {
    const key: string | undefined = Object.keys(assets[kind])[0]
    if (key) return { kind, key }
  }
  return null
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}
