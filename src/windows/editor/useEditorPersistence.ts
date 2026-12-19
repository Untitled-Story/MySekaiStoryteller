import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { logger, describeError as describeLogError } from '@/lib/logger'
import { setProjectAssets } from '@/project/api'
import type { ProjectAssets } from '@/project/assets'
import { setProjectStory } from '@/story/api'
import { storiesEqual, type EditorStory, type HistoryAction } from './editorDocument'

type StorySaveStatus = 'saved' | 'dirty' | 'saving' | 'error'

type PersistedStorySnapshot = {
  projectName: string
  story: EditorStory
}

type QueuedStorySave = {
  projectName: string
  fingerprint: string
  promise: Promise<boolean>
}

type PendingAssetWrite = {
  projectName: string
  assets: ProjectAssets
}

type UseEditorPersistenceOptions = {
  projectName: string | null
  story: EditorStory
  assets: ProjectAssets
  isDirty: boolean
  activeMergeKey: string | null
  dispatchHistory: Dispatch<HistoryAction>
  setActionError: Dispatch<SetStateAction<string | null>>
}

type EditorPersistence = {
  assetsRef: React.MutableRefObject<ProjectAssets>
  storyRef: React.MutableRefObject<EditorStory>
  savingStory: boolean
  savingAssets: boolean
  assetWritePending: boolean
  storySaveStatus: StorySaveStatus
  storySaveError: string | null
  setStorySaveError: Dispatch<SetStateAction<string | null>>
  projectMutationInProgress: boolean
  beginStorySaveSessionRef: React.MutableRefObject<
    (projectName: string, story: EditorStory) => void
  >
  runProjectMutation<TResult>(mutation: () => Promise<TResult>): Promise<TResult>
  flushEditorWrites(): Promise<boolean>
  setAssetsSnapshot(assets: ProjectAssets): void
  adoptExternalAssets(projectName: string, assets: ProjectAssets): void
  scheduleAssetWrite(projectName: string, assets: ProjectAssets): void
  getLastPersistedStory(): EditorStory | null
  invalidateSaveSession(): void
}

const STRUCTURE_AUTOSAVE_DELAY_MS: number = 200
const INPUT_AUTOSAVE_DELAY_MS: number = 800
const ASSET_AUTOSAVE_DELAY_MS: number = 650
const SAVE_RETRY_DELAY_MS: number = 600
const MAX_FLUSH_ATTEMPTS: number = 5

export function useEditorPersistence({
  projectName,
  story,
  assets,
  isDirty,
  activeMergeKey,
  dispatchHistory,
  setActionError
}: UseEditorPersistenceOptions): EditorPersistence {
  const { t } = useTranslation()
  const [savingStory, setSavingStory] = useState<boolean>(false)
  const [savingAssets, setSavingAssets] = useState<boolean>(false)
  const [assetWritePending, setAssetWritePending] = useState<boolean>(false)
  const [storySaveStatus, setStorySaveStatus] = useState<StorySaveStatus>('saved')
  const [storySaveError, setStorySaveError] = useState<string | null>(null)
  const [projectMutationInProgress, setProjectMutationInProgress] = useState<boolean>(false)
  const storySaveTimerRef = useRef<number | null>(null)
  const assetWriteTimerRef = useRef<number | null>(null)
  const projectMutationCountRef = useRef<number>(0)
  const assetsRef = useRef<ProjectAssets>(assets)
  const storyRef = useRef<EditorStory>(story)
  const projectWriteQueueRef = useRef<Promise<void>>(Promise.resolve())
  const queuedStorySaveRef = useRef<QueuedStorySave | null>(null)
  const enqueueStorySaveRef = useRef<
    (projectName: string, snapshot: EditorStory) => Promise<boolean>
  >((): Promise<boolean> => Promise.resolve(false))
  const queuedAssetWriteRef = useRef<Promise<boolean> | null>(null)
  const pendingAssetWriteRef = useRef<PendingAssetWrite | null>(null)
  const externalAssetRevisionRef = useRef<number>(0)
  const lastPersistedStoryRef = useRef<PersistedStorySnapshot | null>(null)
  const saveSessionRef = useRef<number>(0)

  assetsRef.current = assets
  storyRef.current = story

  function clearStorySaveTimer(): void {
    if (storySaveTimerRef.current === null) return
    window.clearTimeout(storySaveTimerRef.current)
    storySaveTimerRef.current = null
  }

  function clearAssetWriteTimer(): void {
    if (assetWriteTimerRef.current === null) return
    window.clearTimeout(assetWriteTimerRef.current)
    assetWriteTimerRef.current = null
  }

  function beginStorySaveSession(projectName: string, savedStory: EditorStory): void {
    clearStorySaveTimer()
    clearAssetWriteTimer()
    saveSessionRef.current += 1
    queuedStorySaveRef.current = null
    queuedAssetWriteRef.current = null
    pendingAssetWriteRef.current = null
    lastPersistedStoryRef.current = { projectName, story: savedStory }
    setSavingStory(false)
    setSavingAssets(false)
    setAssetWritePending(false)
    setStorySaveStatus('saved')
  }

  const beginStorySaveSessionRef = useRef(beginStorySaveSession)
  beginStorySaveSessionRef.current = beginStorySaveSession

  function invalidateSaveSession(): void {
    clearStorySaveTimer()
    clearAssetWriteTimer()
    saveSessionRef.current += 1
    queuedStorySaveRef.current = null
    queuedAssetWriteRef.current = null
    pendingAssetWriteRef.current = null
    setSavingStory(false)
    setSavingAssets(false)
    setAssetWritePending(false)
  }

  function enqueueStorySave(targetProjectName: string, snapshot: EditorStory): Promise<boolean> {
    const fingerprint: string = JSON.stringify(snapshot)
    const queuedSave: QueuedStorySave | null = queuedStorySaveRef.current
    if (
      queuedSave &&
      queuedSave.projectName === targetProjectName &&
      queuedSave.fingerprint === fingerprint
    ) {
      return queuedSave.promise
    }

    const persisted: PersistedStorySnapshot | null = lastPersistedStoryRef.current
    if (
      !queuedSave &&
      persisted?.projectName === targetProjectName &&
      storiesEqual(persisted.story, snapshot)
    ) {
      return Promise.resolve(true)
    }

    const session: number = saveSessionRef.current
    const startedAt: number = performance.now()
    const task: Promise<boolean> = projectWriteQueueRef.current.then(async (): Promise<boolean> => {
      if (session !== saveSessionRef.current) return false
      setSavingStory(true)
      setStorySaveStatus('saving')
      setStorySaveError(null)
      logger.info('editor.story_save_started', {
        projectName: targetProjectName,
        snapshotBytes: fingerprint.length
      })
      try {
        await saveStoryWithRetry(targetProjectName, snapshot)
        if (session !== saveSessionRef.current) return false
        lastPersistedStoryRef.current = { projectName: targetProjectName, story: snapshot }
        dispatchHistory({ type: 'save', story: snapshot })
        const latestMatches: boolean = storiesEqual(storyRef.current, snapshot)
        setStorySaveStatus(latestMatches ? 'saved' : 'dirty')
        logger.info('editor.story_save_completed', {
          projectName: targetProjectName,
          snapshotBytes: fingerprint.length,
          durationMs: Math.round(performance.now() - startedAt),
          latestMatches
        })
        return true
      } catch (error: unknown) {
        if (session !== saveSessionRef.current) return false
        setStorySaveStatus('error')
        setStorySaveError(describeError(error, t('editor.saveStoryFailed')))
        logger.error('editor.story_save_failed', {
          projectName: targetProjectName,
          snapshotBytes: fingerprint.length,
          durationMs: Math.round(performance.now() - startedAt),
          error: describeLogError(error)
        })
        return false
      } finally {
        if (session === saveSessionRef.current) setSavingStory(false)
      }
    })

    projectWriteQueueRef.current = task.then((): void => undefined)
    queuedStorySaveRef.current = { projectName: targetProjectName, fingerprint, promise: task }
    void task.then((): void => {
      if (queuedStorySaveRef.current?.promise === task) queuedStorySaveRef.current = null
    })
    return task
  }

  enqueueStorySaveRef.current = enqueueStorySave

  async function saveStoryWithRetry(
    targetProjectName: string,
    snapshot: EditorStory
  ): Promise<void> {
    try {
      await setProjectStory(targetProjectName, snapshot)
    } catch (error: unknown) {
      logger.warn('editor.story_save_retry', {
        projectName: targetProjectName,
        error: describeLogError(error)
      })
      await waitForDelay(SAVE_RETRY_DELAY_MS)
      await setProjectStory(targetProjectName, snapshot)
    }
  }

  function scheduleAssetWrite(targetProjectName: string, nextAssets: ProjectAssets): void {
    pendingAssetWriteRef.current = { projectName: targetProjectName, assets: nextAssets }
    setAssetWritePending(true)
    clearAssetWriteTimer()
    assetWriteTimerRef.current = window.setTimeout((): void => {
      assetWriteTimerRef.current = null
      void flushAssetWrites()
    }, ASSET_AUTOSAVE_DELAY_MS)
  }

  function enqueueAssetWrite(write: PendingAssetWrite): Promise<boolean> {
    const session: number = saveSessionRef.current
    const externalRevision: number = externalAssetRevisionRef.current
    const task: Promise<boolean> = projectWriteQueueRef.current.then(async (): Promise<boolean> => {
      if (session !== saveSessionRef.current) return false
      setSavingAssets(true)
      try {
        await saveAssetsWithRetry(write.projectName, write.assets)
        if (session !== saveSessionRef.current) return false
        setActionError(null)
        if (!pendingAssetWriteRef.current) setAssetWritePending(false)
        return true
      } catch (error: unknown) {
        if (session !== saveSessionRef.current) return false
        if (
          !pendingAssetWriteRef.current &&
          externalRevision === externalAssetRevisionRef.current
        ) {
          pendingAssetWriteRef.current = write
        }
        setAssetWritePending(true)
        setActionError(describeError(error, t('editor.saveAssetsFailed')))
        logger.error('editor.assets_save_failed', {
          projectName: write.projectName,
          error: describeLogError(error)
        })
        return false
      } finally {
        if (session === saveSessionRef.current) setSavingAssets(false)
      }
    })
    projectWriteQueueRef.current = task.then((): void => undefined)
    queuedAssetWriteRef.current = task
    void task.then((): void => {
      if (queuedAssetWriteRef.current === task) queuedAssetWriteRef.current = null
    })
    return task
  }

  async function saveAssetsWithRetry(
    targetProjectName: string,
    nextAssets: ProjectAssets
  ): Promise<void> {
    try {
      await setProjectAssets(targetProjectName, nextAssets)
    } catch (error: unknown) {
      logger.warn('editor.assets_save_retry', {
        projectName: targetProjectName,
        error: describeLogError(error)
      })
      await waitForDelay(SAVE_RETRY_DELAY_MS)
      await setProjectAssets(targetProjectName, nextAssets)
    }
  }

  async function flushAssetWrites(): Promise<boolean> {
    clearAssetWriteTimer()
    for (let attempt: number = 0; attempt < MAX_FLUSH_ATTEMPTS; attempt += 1) {
      const pendingWrite: PendingAssetWrite | null = pendingAssetWriteRef.current
      if (pendingWrite) pendingAssetWriteRef.current = null
      const task: Promise<boolean> | null = pendingWrite
        ? enqueueAssetWrite(pendingWrite)
        : queuedAssetWriteRef.current
      if (!task) return true
      const saved: boolean = await task
      if (!saved) return false
      if (!pendingAssetWriteRef.current) return true
    }
    setActionError(t('editor.assetsChanging'))
    return false
  }

  async function saveStory(): Promise<boolean> {
    if (!projectName) return false
    clearStorySaveTimer()
    for (let attempt: number = 0; attempt < MAX_FLUSH_ATTEMPTS; attempt += 1) {
      const snapshot: EditorStory = storyRef.current
      const saved: boolean = await enqueueStorySave(projectName, snapshot)
      if (!saved) return false
      const latestStory: EditorStory = storyRef.current
      const queuedSave: QueuedStorySave | null = queuedStorySaveRef.current
      const queuedDifferentSnapshot: boolean = Boolean(
        queuedSave &&
          queuedSave.projectName === projectName &&
          queuedSave.fingerprint !== JSON.stringify(latestStory)
      )
      const persisted: PersistedStorySnapshot | null = lastPersistedStoryRef.current
      if (
        !queuedDifferentSnapshot &&
        persisted?.projectName === projectName &&
        storiesEqual(persisted.story, latestStory)
      )
        return true
    }
    setStorySaveStatus('error')
    setStorySaveError(t('editor.storyChanging'))
    return false
  }

  async function flushEditorWrites(): Promise<boolean> {
    const storySaved: boolean = await saveStory()
    const assetsSaved: boolean = await flushAssetWrites()
    await projectWriteQueueRef.current
    return storySaved && assetsSaved
  }

  function runProjectMutation<TResult>(mutation: () => Promise<TResult>): Promise<TResult> {
    function finishProjectMutation(): void {
      projectMutationCountRef.current = Math.max(0, projectMutationCountRef.current - 1)
      setProjectMutationInProgress(projectMutationCountRef.current > 0)
    }
    projectMutationCountRef.current += 1
    setProjectMutationInProgress(true)
    const task: Promise<TResult> = projectWriteQueueRef.current.then(mutation)
    projectWriteQueueRef.current = task.then(
      (): void => undefined,
      (): void => undefined
    )
    void task.then(finishProjectMutation, finishProjectMutation)
    return task
  }

  useEffect((): (() => void) | undefined => {
    if (!projectName) return undefined
    clearStorySaveTimer()
    const fingerprint: string = JSON.stringify(story)
    const queuedSave: QueuedStorySave | null = queuedStorySaveRef.current
    const hasDifferentQueuedSave: boolean = Boolean(
      queuedSave && queuedSave.projectName === projectName && queuedSave.fingerprint !== fingerprint
    )
    if (!isDirty && !hasDifferentQueuedSave) {
      setStorySaveStatus('saved')
      return undefined
    }
    setStorySaveStatus(
      (current: StorySaveStatus): StorySaveStatus => (current === 'saving' ? current : 'dirty')
    )
    const delayMs: number = activeMergeKey ? INPUT_AUTOSAVE_DELAY_MS : STRUCTURE_AUTOSAVE_DELAY_MS
    storySaveTimerRef.current = window.setTimeout((): void => {
      storySaveTimerRef.current = null
      void enqueueStorySaveRef.current(projectName, story)
    }, delayMs)
    return clearStorySaveTimer
  }, [activeMergeKey, isDirty, projectName, story])

  useEffect(
    (): (() => void) => (): void => {
      clearStorySaveTimer()
      clearAssetWriteTimer()
      saveSessionRef.current += 1
    },
    []
  )

  return {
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
    runProjectMutation,
    flushEditorWrites,
    setAssetsSnapshot(nextAssets: ProjectAssets): void {
      assetsRef.current = nextAssets
    },
    adoptExternalAssets(targetProjectName: string, nextAssets: ProjectAssets): void {
      assetsRef.current = nextAssets
      externalAssetRevisionRef.current += 1
      const hadPendingWrite: boolean =
        pendingAssetWriteRef.current?.projectName === targetProjectName
      clearAssetWriteTimer()
      pendingAssetWriteRef.current = null
      setAssetWritePending(false)
      if (hadPendingWrite || queuedAssetWriteRef.current !== null) {
        void enqueueAssetWrite({ projectName: targetProjectName, assets: nextAssets })
      }
    },
    scheduleAssetWrite,
    getLastPersistedStory(): EditorStory | null {
      return lastPersistedStoryRef.current?.story ?? null
    },
    invalidateSaveSession
  }
}

function waitForDelay(delayMs: number): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    window.setTimeout(resolve, delayMs)
  })
}

function describeError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}
