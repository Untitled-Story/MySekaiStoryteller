import type * as PixiNamespace from 'pixi.js'
import { listen, type Event as TauriEvent, type UnlistenFn } from '@tauri-apps/api/event'
import { i18n } from '@/i18n'
import { describeError, logger } from '@/lib/logger'
import { localAssetUrl } from '@/lib/projectAssetUrl'
import { getVersion } from '@tauri-apps/api/app'
import { getRuntimePlatform } from '@/lib/platform'
import {
  getProjectAssets,
  getProjects,
  createProject,
  renameProject,
  deleteProject,
  setProjectAssets,
  registerProjectModel,
  getProjectAssetReferences,
  renameProjectAsset,
  deleteProjectAsset
} from '@/project/api'
import { getProjectStory, setProjectStory } from '@/story/api'
import {
  inspectProjectArchive,
  importProjectArchive,
  exportProjectArchive,
  PROJECTS_CHANGED_BROWSER_EVENT
} from '@/project/archive'
import {
  getModelRegistry,
  importGlobalModel,
  renameGlobalModel,
  deleteGlobalModel,
  getModelReferences
} from '@/modelRegistry/api'
import {
  listSekaiModels,
  downloadSekaiModel,
  prepareSekaiModelPreview,
  onSekaiModelDownloadProgress
} from '@/modelDownload/api'
import {
  getProjectMetadata,
  importProjectAsset,
  patchProjectMetadata,
  setProjectMetadata,
  type ProjectMetadataPatch
} from '@/project/api'
import type { ProjectAssetKind, ProjectAssets } from '@/project/assets'
import type { ProjectExtensionRequirement, ProjectMetadata } from '@/project/metadata'
import { normalizeStoryIds } from '@/story/document'
import {
  formatExtensionSnippetKey,
  registerExtensionSnippetHandler,
  registerExtensionVisualEffect
} from '@/story/extensionHooks'
import type { IdentifiedSnippetData, IdentifiedStoryData, SnippetInput, StoryInput } from '@/story'
import {
  EXTENSIONS_CHANGED_EVENT,
  EXTENSION_HTTP_STREAM_EVENT,
  EXTENSION_STORAGE_CHANGED_EVENT,
  abortExtensionHttpRequest,
  extensionHttpFetch,
  extensionHttpFetchStream,
  getExtensionStorage,
  importProjectAssetBytes,
  listExtensions,
  patchExtensionStorage,
  type ExtensionHttpStreamPayload
} from './api'
import { satisfiesSemverRange } from './semver'
import {
  EXTENSION_API_VERSION,
  type DisposeFn,
  type ExtensionActivateReturn,
  type ExtensionApi,
  type ExtensionCommandDefinition,
  type ExtensionDialogOptions,
  type ExtensionEventMap,
  type ExtensionEventName,
  type ExtensionKeyValueStore,
  type ExtensionModule,
  type ExtensionPageDefinition,
  type ExtensionPickedFile,
  type ExtensionPlaybackState,
  type ExtensionProjectSnapshot,
  type ExtensionRuntimeRecord,
  type ExtensionSettingField,
  type ExtensionSettingsDefinition,
  type ExtensionSlotDefinition,
  type ExtensionSlotId,
  type ExtensionSnippetDefinition,
  type ExtensionThemeDefinition,
  type ExtensionVfxDefinition,
  type ExtensionWindowTarget,
  type InstalledExtension,
  type MissingExtensionRequirement,
  type RegisteredCommand,
  type RegisteredPage,
  type RegisteredSlot,
  type RegisteredSnippetTemplate,
  type RegisteredTheme,
  type StoryEditBuilder
} from './types'

export const EXTENSION_ASSETS_CHANGED_BROWSER_EVENT = 'extension-assets-changed'

export type ExtensionEditorBridge = {
  getStory(): IdentifiedStoryData | null
  getSelection(): {
    readonly snippetId: string | null
    readonly snippet: IdentifiedSnippetData | null
  }
  getSelectedSnippetIds?(): readonly string[]
  selectSnippets?(snippetIds: readonly string[]): void
  hasAssetReference?(kind: ProjectAssetKind, key: string): boolean
  flushWrites?(): Promise<boolean>
  runProjectMutation?<TResult>(mutation: () => Promise<TResult>): Promise<TResult>
  renameAsset?(
    projectName: string,
    kind: ProjectAssetKind,
    oldKey: string,
    newKey: string
  ): Promise<ProjectAssets>
  playbackCommand?(command: 'play' | 'pause' | 'stop' | 'seek', snippetId?: string): void
  commitStory(nextStory: IdentifiedStoryData): void
  selectSnippet(snippetId: string | null): void
}

export type ExtensionUiBridge = {
  notify(message: string, variant: 'info' | 'success' | 'error'): void
  confirm(options: {
    title: string
    description?: string
    confirmLabel?: string
    cancelLabel?: string
  }): Promise<boolean>
}

export type ActiveExtensionDialog = {
  readonly id: number
  readonly extensionId: string
  readonly options: ExtensionDialogOptions
  readonly close: () => void
}

export type ExtensionHostSnapshot = {
  readonly window: ExtensionWindowTarget
  readonly initialized: boolean
  readonly extensions: readonly ExtensionRuntimeRecord[]
  readonly commands: readonly RegisteredCommand[]
  readonly pages: readonly RegisteredPage[]
  readonly slots: readonly RegisteredSlot[]
  readonly snippetTemplates: readonly RegisteredSnippetTemplate[]
  readonly themes: readonly RegisteredTheme[]
  readonly settingsSchemas: Readonly<Record<string, ExtensionSettingsDefinition>>
  readonly activeDialog: ActiveExtensionDialog | null
}

type ActiveExtensionInstance = {
  readonly installed: InstalledExtension
  readonly disposers: DisposeFn[]
  readonly exports?: Record<string, unknown>
}

type EventListenerEntry<TEvent extends ExtensionEventName = ExtensionEventName> = {
  readonly extensionId: string
  readonly listener: (payload: ExtensionEventMap[TEvent]) => void
}

const SETTINGS_STORAGE_PREFIX = '__ext_setting__:'

export function qualifyExtensionName(extensionId: string, localName: string): string {
  const trimmed: string = localName.trim()
  if (!trimmed) {
    throw new Error('Extension contribution name must not be empty')
  }
  const prefix = `ext.${extensionId}/`
  return trimmed.startsWith(prefix) ? trimmed : `${prefix}${trimmed}`
}

export class ExtensionHost {
  private windowTarget: ExtensionWindowTarget = 'main'
  private initialized = false
  private readyPromise: Promise<void> | null = null
  private resolveReady: (() => void) | null = null
  private hostGeneration = 0
  private syncGeneration = 0
  private projectSessionId = 0
  private syncInFlight: Promise<void> | null = null
  private syncQueued = false
  private unlistenBackend: UnlistenFn | null = null
  private unlistenStorage: UnlistenFn | null = null
  private moduleLoadNonce = 0
  private dialogNonce = 0
  private activeDialog: ActiveExtensionDialog | null = null

  private readonly records = new Map<string, ExtensionRuntimeRecord>()
  private readonly active = new Map<string, ActiveExtensionInstance>()
  private readonly activating = new Set<string>()
  private readonly commands = new Map<string, RegisteredCommand>()
  private readonly pages = new Map<string, RegisteredPage>()
  private readonly slots = new Map<string, RegisteredSlot>()
  private readonly snippetTemplates = new Map<string, RegisteredSnippetTemplate>()
  private readonly themes = new Map<string, RegisteredTheme>()
  private readonly settingsSchemas = new Map<string, ExtensionSettingsDefinition>()
  private readonly eventListeners = new Map<ExtensionEventName, Set<EventListenerEntry>>()
  private readonly snapshotListeners = new Set<() => void>()

  private currentProject: ExtensionProjectSnapshot | null = null
  private currentPlayback: ExtensionPlaybackState = { status: 'idle', projectName: null }
  private editorBridge: ExtensionEditorBridge | null = null
  private uiBridge: ExtensionUiBridge | null = null
  private cachedSnapshot: ExtensionHostSnapshot | null = null

  async start(windowTarget: ExtensionWindowTarget): Promise<void> {
    this.windowTarget = windowTarget
    if (!this.unlistenBackend) {
      try {
        this.unlistenBackend = await listen(EXTENSIONS_CHANGED_EVENT, (): void => {
          void this.sync()
        })
      } catch (error: unknown) {
        logger.warn('extensions.listen_failed', { error: describeError(error) })
      }
    }
    if (!this.unlistenStorage) {
      try {
        this.unlistenStorage = await listen<{
          extensionId: string
          projectName?: string | null
        }>(
          EXTENSION_STORAGE_CHANGED_EVENT,
          (event: TauriEvent<{ extensionId: string; projectName?: string | null }>): void => {
            this.emit('storage:change', {
              extensionId: event.payload.extensionId,
              projectName: event.payload.projectName ?? null
            })
          }
        )
      } catch (error: unknown) {
        logger.warn('extensions.listen_storage_failed', { error: describeError(error) })
      }
    }
    await this.sync()
  }

  whenReady(timeoutMs = 10_000): Promise<void> {
    if (this.initialized) return Promise.resolve()
    if (!this.readyPromise) {
      this.readyPromise = new Promise<void>((resolve): void => {
        this.resolveReady = resolve
      })
    }
    if (timeoutMs <= 0) return this.readyPromise
    return new Promise<void>((resolve, reject): void => {
      const timer: number = window.setTimeout((): void => {
        reject(new Error('Extension host initialization timed out'))
      }, timeoutMs)
      this.readyPromise?.then(
        (): void => {
          window.clearTimeout(timer)
          resolve()
        },
        (error: unknown): void => {
          window.clearTimeout(timer)
          reject(error)
        }
      )
    })
  }

  async setWindowTarget(windowTarget: ExtensionWindowTarget): Promise<void> {
    if (this.windowTarget === windowTarget) return
    this.windowTarget = windowTarget
    this.hostGeneration += 1
    this.invalidateSnapshot()
    await this.sync()
  }

  stop(): void {
    this.hostGeneration += 1
    this.unlistenBackend?.()
    this.unlistenBackend = null
    this.unlistenStorage?.()
    this.unlistenStorage = null
    this.activeDialog = null
    for (const id of [...this.active.keys()].reverse()) {
      this.deactivateExtension(id)
    }
    this.activating.clear()
    this.records.clear()
    this.initialized = false
    this.readyPromise = null
    this.resolveReady = null
    this.invalidateSnapshot()
  }

  async sync(): Promise<void> {
    if (this.syncInFlight) {
      this.syncQueued = true
      await this.syncInFlight
      return
    }
    this.syncInFlight = this.runSync()
    try {
      await this.syncInFlight
    } finally {
      this.syncInFlight = null
      if (this.syncQueued) {
        this.syncQueued = false
        await this.sync()
      }
    }
  }

  getSnapshot(): ExtensionHostSnapshot {
    if (this.cachedSnapshot) return this.cachedSnapshot
    this.cachedSnapshot = {
      window: this.windowTarget,
      initialized: this.initialized,
      extensions: [...this.records.values()],
      commands: [...this.commands.values()],
      pages: [...this.pages.values()].sort(
        (a: RegisteredPage, b: RegisteredPage): number => a.order - b.order
      ),
      slots: [...this.slots.values()].sort(
        (a: RegisteredSlot, b: RegisteredSlot): number => a.order - b.order
      ),
      snippetTemplates: [...this.snippetTemplates.values()],
      themes: [...this.themes.values()],
      settingsSchemas: Object.fromEntries(this.settingsSchemas.entries()),
      activeDialog: this.activeDialog
    }
    return this.cachedSnapshot
  }

  getSettingsSchema(extensionId: string): ExtensionSettingsDefinition | undefined {
    return this.settingsSchemas.get(extensionId)
  }

  closeActiveDialog(): void {
    if (!this.activeDialog) return
    this.activeDialog = null
    this.invalidateSnapshot()
  }

  subscribe(listener: () => void): DisposeFn {
    this.snapshotListeners.add(listener)
    return (): void => {
      this.snapshotListeners.delete(listener)
    }
  }

  getSlotsFor(slotId: ExtensionSlotId): RegisteredSlot[] {
    return this.getSnapshot().slots.filter(
      (entry: RegisteredSlot): boolean => entry.slot === slotId
    )
  }

  async executeCommand(commandId: string, args?: unknown): Promise<void> {
    const command: RegisteredCommand | undefined = this.commands.get(commandId)
    if (!command) {
      throw new Error(`Command not found: ${commandId}`)
    }
    try {
      await command.run(args)
    } catch (error: unknown) {
      logger.error('extensions.command_failed', {
        extensionId: command.extensionId,
        commandId,
        error: describeError(error)
      })
      throw error
    }
  }

  setProjectContext(project: ExtensionProjectSnapshot | null): void {
    const previousName: string | null = this.currentProject?.name ?? null
    if (previousName !== (project?.name ?? null)) {
      this.projectSessionId += 1
    }
    this.currentProject = project
    if (previousName && previousName !== project?.name) {
      this.emit('project:close', { projectName: previousName })
    }
    if (project && project.name !== previousName) {
      this.emit('project:open', { project })
    }
  }

  updateProjectAssets(projectName: string, assets: ProjectAssets): void {
    if (this.currentProject?.name === projectName) {
      this.currentProject = { ...this.currentProject, assets }
    }
    this.emit('assets:change', { projectName, assets })
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent(EXTENSION_ASSETS_CHANGED_BROWSER_EVENT, { detail: { projectName, assets } })
      )
    }
  }

  private async notifyProjectsChanged(): Promise<void> {
    const projects: readonly string[] = await getProjects()
    this.emit('projects:change', { projects })
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_BROWSER_EVENT))
    }
  }

  notifyStoryChanged(projectName: string, story: IdentifiedStoryData): void {
    this.emit('story:change', { projectName, story })
  }

  notifySelectionChanged(
    projectName: string | null,
    snippetId: string | null,
    snippet: IdentifiedSnippetData | null
  ): void {
    this.emit('selection:change', {
      projectName,
      snippetId,
      snippet,
      snippetIds: this.editorBridge?.getSelectedSnippetIds?.() ?? (snippetId ? [snippetId] : [])
    })
  }

  setPlaybackState(state: ExtensionPlaybackState): void {
    this.currentPlayback = state
    this.emit('playback:state', state)
  }

  setEditorBridge(bridge: ExtensionEditorBridge | null): DisposeFn {
    this.editorBridge = bridge
    return (): void => {
      if (this.editorBridge === bridge) {
        this.editorBridge = null
      }
    }
  }

  private async runEditorProjectMutation<TResult>(
    mutation: () => Promise<TResult>
  ): Promise<TResult> {
    const bridge = this.editorBridge
    if (!bridge) return mutation()
    if (bridge.flushWrites && !(await bridge.flushWrites())) {
      throw new Error('Cannot modify the project while editor changes are unsaved')
    }
    return bridge.runProjectMutation ? bridge.runProjectMutation(mutation) : mutation()
  }

  setUiBridge(bridge: ExtensionUiBridge | null): DisposeFn {
    this.uiBridge = bridge
    return (): void => {
      if (this.uiBridge === bridge) {
        this.uiBridge = null
      }
    }
  }

  checkProjectRequirements(
    requires: readonly ProjectExtensionRequirement[] | undefined
  ): MissingExtensionRequirement[] {
    if (!requires || requires.length === 0) return []
    const missing: MissingExtensionRequirement[] = []
    for (const requirement of requires) {
      const record: ExtensionRuntimeRecord | undefined = this.records.get(requirement.id)
      if (!record) {
        missing.push({ requirement, reason: 'not-installed' })
        continue
      }
      if (!record.installed.enabled) {
        missing.push({
          requirement,
          reason: 'disabled',
          installedVersion: record.installed.manifest.version
        })
        continue
      }
      if (!satisfiesSemverRange(record.installed.manifest.version, requirement.range)) {
        missing.push({
          requirement,
          reason: 'version-mismatch',
          installedVersion: record.installed.manifest.version
        })
      }
    }
    return missing
  }

  private markInitialized(): void {
    this.initialized = true
    if (this.resolveReady) {
      const resolve = this.resolveReady
      this.resolveReady = null
      resolve()
    }
  }

  private async runSync(): Promise<void> {
    const runHostGen: number = this.hostGeneration
    const runSyncGen: number = ++this.syncGeneration

    let installedList: InstalledExtension[] = []
    try {
      installedList = await listExtensions()
    } catch (error: unknown) {
      logger.warn('extensions.list_failed', { error: describeError(error) })
      if (this.hostGeneration === runHostGen) {
        this.markInitialized()
        this.invalidateSnapshot()
      }
      return
    }

    if (this.hostGeneration !== runHostGen) return

    const installedById = new Map<string, InstalledExtension>()
    for (const ext of installedList) {
      installedById.set(ext.manifest.id, ext)
    }

    // Deactivate removed, disabled, updated, or non-matching extensions first.
    for (const [id, instance] of [...this.active.entries()].reverse()) {
      const next: InstalledExtension | undefined = installedById.get(id)
      const changed: boolean =
        !next ||
        !next.enabled ||
        !next.manifest.match.includes(this.windowTarget) ||
        next.updatedAt !== instance.installed.updatedAt ||
        next.manifest.version !== instance.installed.manifest.version
      if (changed) {
        this.deactivateExtension(id)
      }
    }

    // Cascade-deactivate any remaining active extensions whose dependencies are now missing or incompatible.
    let cascaded = true
    while (cascaded) {
      cascaded = false
      for (const [id, instance] of [...this.active.entries()].reverse()) {
        if (this.verifyDependencies(instance.installed) !== null) {
          this.deactivateExtension(id)
          cascaded = true
        }
      }
    }

    this.records.clear()
    const candidates: InstalledExtension[] = []
    for (const ext of installedList) {
      if (!ext.enabled) {
        this.records.set(ext.manifest.id, { installed: ext, status: 'disabled' })
        continue
      }
      if (!ext.manifest.match.includes(this.windowTarget)) {
        this.records.set(ext.manifest.id, { installed: ext, status: 'inactive' })
        continue
      }
      candidates.push(ext)
    }

    const ordered: InstalledExtension[] = sortByDependencies(candidates)
    const candidateById = new Map<string, InstalledExtension>(
      ordered.map((ext: InstalledExtension): [string, InstalledExtension] => [ext.manifest.id, ext])
    )
    const neededEagerly = new Set<string>()
    const markDepsEager = (ext: InstalledExtension): void => {
      for (const rawReq of ext.manifest.require) {
        const atIdx: number = rawReq.indexOf('@')
        if (atIdx <= 0) continue
        const depId: string = rawReq.slice(0, atIdx)
        if (neededEagerly.has(depId)) continue
        neededEagerly.add(depId)
        const depExt: InstalledExtension | undefined = candidateById.get(depId)
        if (depExt) markDepsEager(depExt)
      }
    }
    for (const ext of ordered) {
      if (ext.manifest.runAt !== 'idle') {
        markDepsEager(ext)
      }
    }

    const idleQueue: InstalledExtension[] = []

    for (const ext of ordered) {
      if (this.hostGeneration !== runHostGen) return
      if (this.active.has(ext.manifest.id)) {
        this.records.set(ext.manifest.id, { installed: ext, status: 'active' })
        continue
      }
      if (ext.manifest.runAt === 'idle' && !neededEagerly.has(ext.manifest.id)) {
        this.records.set(ext.manifest.id, { installed: ext, status: 'inactive' })
        idleQueue.push(ext)
      } else {
        await this.activateExtension(ext, runHostGen)
      }
    }

    if (this.hostGeneration !== runHostGen) return

    this.markInitialized()
    this.invalidateSnapshot()
    this.emit('extensions:change', { extensions: this.getSnapshot().extensions })

    if (idleQueue.length > 0) {
      scheduleIdle((): void => {
        void (async (): Promise<void> => {
          if (this.hostGeneration !== runHostGen || this.syncGeneration !== runSyncGen) return
          for (const ext of idleQueue) {
            if (this.hostGeneration !== runHostGen || this.syncGeneration !== runSyncGen) return
            const current: ExtensionRuntimeRecord | undefined = this.records.get(ext.manifest.id)
            if (!current || current.installed.updatedAt !== ext.updatedAt || !ext.enabled) continue
            if (this.active.has(ext.manifest.id) || this.activating.has(ext.manifest.id)) continue
            await this.activateExtension(ext, runHostGen)
          }
          if (this.hostGeneration !== runHostGen || this.syncGeneration !== runSyncGen) return
          this.invalidateSnapshot()
          this.emit('extensions:change', { extensions: this.getSnapshot().extensions })
        })()
      })
    }
  }

  private async activateExtension(
    installed: InstalledExtension,
    expectedHostGen: number
  ): Promise<void> {
    const id: string = installed.manifest.id
    if (this.active.has(id) || this.activating.has(id)) return

    const depError: string | null = this.verifyDependencies(installed)
    if (depError) {
      logger.warn('extensions.dependency_error', { extensionId: id, error: depError })
      this.records.set(id, { installed, status: 'error', error: depError })
      return
    }

    this.activating.add(id)
    const disposers: DisposeFn[] = []

    try {
      // Pixi is only needed by extension code, so the main window does not load it until one is activated.
      const pixi: typeof PixiNamespace = await import('pixi.js')
      const api: ExtensionApi = this.createApiFor(installed, disposers, pixi)
      this.moduleLoadNonce += 1
      const entryUrl = `${localAssetUrl(installed.rootPath, installed.manifest.entry)}?v=${installed.updatedAt}-${this.moduleLoadNonce}`
      const mod = (await import(/* @vite-ignore */ entryUrl)) as ExtensionModule
      if (this.hostGeneration !== expectedHostGen) {
        runDisposersSafely(id, disposers)
        return
      }
      const activateFn = mod.default ?? mod.activate
      if (typeof activateFn !== 'function') {
        throw new Error('Extension entry must export a default or named `activate(api)` function')
      }

      const returned: ExtensionActivateReturn = await activateFn(api)
      let exportsObj: Record<string, unknown> | undefined
      if (typeof returned === 'function') {
        disposers.push(returned)
      } else if (returned && typeof returned === 'object') {
        exportsObj = returned.exports
        if (typeof returned.dispose === 'function') {
          disposers.push(returned.dispose)
        }
      }

      const currentRecord: ExtensionRuntimeRecord | undefined = this.records.get(id)
      const stillEligible: boolean =
        this.hostGeneration === expectedHostGen &&
        (!currentRecord ||
          (currentRecord.status !== 'disabled' &&
            currentRecord.installed.enabled &&
            currentRecord.installed.updatedAt === installed.updatedAt))
      if (!stillEligible) {
        runDisposersSafely(id, disposers)
        return
      }

      this.active.set(id, { installed, disposers, exports: exportsObj })
      this.records.set(id, { installed, status: 'active' })
      this.invalidateSnapshot()
      logger.info('extensions.activated', {
        extensionId: id,
        version: installed.manifest.version,
        window: this.windowTarget
      })
    } catch (error: unknown) {
      const message: string = error instanceof Error ? error.message : String(error)
      logger.error('extensions.activate_failed', {
        extensionId: id,
        window: this.windowTarget,
        error: describeError(error)
      })
      runDisposersSafely(id, disposers)
      if (this.hostGeneration === expectedHostGen) {
        this.records.set(id, { installed, status: 'error', error: message })
      }
    } finally {
      this.activating.delete(id)
    }
  }

  private deactivateExtension(extensionId: string): void {
    const instance: ActiveExtensionInstance | undefined = this.active.get(extensionId)
    if (!instance) return
    this.active.delete(extensionId)
    if (this.activeDialog?.extensionId === extensionId) {
      this.activeDialog = null
    }
    runDisposersSafely(extensionId, instance.disposers)
    this.settingsSchemas.delete(extensionId)
    logger.info('extensions.deactivated', { extensionId, window: this.windowTarget })
  }

  private verifyDependencies(installed: InstalledExtension): string | null {
    for (const rawReq of installed.manifest.require) {
      const atIdx: number = rawReq.indexOf('@')
      if (atIdx <= 0) return `Invalid require syntax: ${rawReq}`
      const depId: string = rawReq.slice(0, atIdx)
      const range: string = rawReq.slice(atIdx + 1)
      const depInstance: ActiveExtensionInstance | undefined = this.active.get(depId)
      if (!depInstance) {
        return `Missing required extension: ${depId} (${range})`
      }
      if (!satisfiesSemverRange(depInstance.installed.manifest.version, range)) {
        return `Incompatible extension ${depId}: requires ${range}, found ${depInstance.installed.manifest.version}`
      }
    }
    return null
  }

  private createApiFor(
    installed: InstalledExtension,
    disposers: DisposeFn[],
    pixi: typeof PixiNamespace
  ): ExtensionApi {
    const extensionId: string = installed.manifest.id
    const track = (dispose: DisposeFn): DisposeFn => {
      let disposed = false
      const wrapped: DisposeFn = (): void => {
        if (disposed) return
        disposed = true
        try {
          dispose()
        } catch (error: unknown) {
          logger.warn('extensions.dispose_failed', {
            extensionId,
            error: describeError(error)
          })
        }
      }
      disposers.push(wrapped)
      return wrapped
    }

    const extensionStore: ExtensionKeyValueStore = createStorageStore(extensionId)
    const addProjectRequirement = async (range?: string): Promise<boolean> => {
      const project: ExtensionProjectSnapshot | null = this.currentProject
      if (!project) return false
      const session: number = this.projectSessionId
      const targetRange: string = range?.trim() || `^${installed.manifest.version}`
      const existing: readonly ProjectExtensionRequirement[] = project.metadata.requires ?? []
      if (
        existing.some(
          (item: ProjectExtensionRequirement): boolean =>
            item.id === extensionId && item.range === targetRange
        )
      ) {
        return false
      }
      const nextRequires: ProjectExtensionRequirement[] = [
        ...existing.filter((item: ProjectExtensionRequirement): boolean => item.id !== extensionId),
        { id: extensionId, range: targetRange }
      ]
      const nextMetadata: ProjectMetadata = {
        ...project.metadata,
        requires: nextRequires
      }
      await setProjectMetadata(project.name, nextMetadata)
      if (this.projectSessionId === session && this.currentProject?.name === project.name) {
        this.currentProject = { ...this.currentProject, metadata: nextMetadata }
      }
      return true
    }

    const syncRequiresIfUsed = (story: IdentifiedStoryData): void => {
      if (storyUsesExtension(story.snippets, extensionId)) {
        void addProjectRequirement().catch((error: unknown): void => {
          logger.warn('extensions.auto_require_failed', {
            extensionId,
            error: describeError(error)
          })
        })
      }
    }

    return {
      meta: {
        id: extensionId,
        version: installed.manifest.version,
        apiVersion: installed.manifest.apiVersion as 1 | typeof EXTENSION_API_VERSION,
        window: this.windowTarget,
        namespace: (localName: string): string => qualifyExtensionName(extensionId, localName),
        assetUrl: (relativePath: string): string => localAssetUrl(installed.rootPath, relativePath),
        getExports: <TExports = Record<string, unknown>>(depId: string): TExports | undefined =>
          this.active.get(depId)?.exports as TExports | undefined,
        listExtensions: (): readonly ExtensionRuntimeRecord[] => this.getSnapshot().extensions,
        listCommands: (): readonly RegisteredCommand[] => this.getSnapshot().commands,
        listSnippetTemplates: (): readonly RegisteredSnippetTemplate[] =>
          this.getSnapshot().snippetTemplates
      },
      register: {
        vfx: (name: string, definition: ExtensionVfxDefinition): DisposeFn => {
          const qualified: string = qualifyExtensionName(extensionId, name)
          const dispose = registerExtensionVisualEffect({
            name: qualified,
            targets: definition.targets,
            factory: definition.factory,
            extensionId,
            description: definition.description,
            schema: definition.schema
          })
          return track(dispose)
        },
        snippet: (name: string, definition: ExtensionSnippetDefinition): DisposeFn => {
          const qualified: string = formatExtensionSnippetKey(extensionId, name)
          const disposeHandler = registerExtensionSnippetHandler({
            qualifiedName: qualified,
            extensionId,
            name,
            label: definition.label,
            description: definition.description,
            schema: definition.schema,
            run: definition.run,
            reduce: definition.reduce,
            summary: definition.summary,
            mountInspector: definition.mountInspector
          })
          const template: RegisteredSnippetTemplate = {
            id: qualified,
            extensionId,
            name,
            label: definition.label ?? name,
            description: definition.description,
            schema: definition.schema,
            defaultData: definition.defaultData ?? {}
          }
          this.snippetTemplates.set(qualified, template)
          this.invalidateSnapshot()
          return track((): void => {
            disposeHandler()
            if (this.snippetTemplates.get(qualified) === template) {
              this.snippetTemplates.delete(qualified)
              this.invalidateSnapshot()
            }
          })
        },
        command: (name: string, definition: ExtensionCommandDefinition): DisposeFn => {
          const qualified: string = qualifyExtensionName(extensionId, name)
          const entry: RegisteredCommand = {
            id: qualified,
            extensionId,
            name,
            title: definition.title,
            description: definition.description,
            shortcut: definition.shortcut,
            schema: definition.schema,
            run: definition.run
          }
          this.commands.set(qualified, entry)
          this.invalidateSnapshot()
          return track((): void => {
            if (this.commands.get(qualified) === entry) {
              this.commands.delete(qualified)
              this.invalidateSnapshot()
            }
          })
        },
        page: (name: string, definition: ExtensionPageDefinition): DisposeFn => {
          const qualified: string = qualifyExtensionName(extensionId, name)
          const entry: RegisteredPage = {
            id: qualified,
            extensionId,
            name,
            routePath: `/ext/${encodeURIComponent(extensionId)}/${encodeURIComponent(name)}`,
            title: definition.title,
            description: definition.description,
            order: definition.order ?? 100,
            mount: definition.mount
          }
          this.pages.set(qualified, entry)
          this.invalidateSnapshot()
          return track((): void => {
            if (this.pages.get(qualified) === entry) {
              this.pages.delete(qualified)
              this.invalidateSnapshot()
            }
          })
        },
        slot: (name: string, definition: ExtensionSlotDefinition): DisposeFn => {
          const qualified: string = qualifyExtensionName(extensionId, name)
          const entry: RegisteredSlot = {
            id: qualified,
            extensionId,
            name,
            slot: definition.slot,
            description: definition.description,
            order: definition.order ?? 100,
            mount: definition.mount,
            update: definition.update
          }
          this.slots.set(qualified, entry)
          this.invalidateSnapshot()
          return track((): void => {
            if (this.slots.get(qualified) === entry) {
              this.slots.delete(qualified)
              this.invalidateSnapshot()
            }
          })
        },
        css: (cssText: string): DisposeFn => {
          if (typeof document === 'undefined') return (): void => undefined
          const styleEl: HTMLStyleElement = document.createElement('style')
          styleEl.dataset.extId = extensionId
          styleEl.dataset.extStyle = 'css'
          styleEl.textContent = cssText
          document.head.appendChild(styleEl)
          return track((): void => {
            styleEl.remove()
          })
        },
        locale: (language: string, resources: Readonly<Record<string, unknown>>): DisposeFn => {
          const ns = `ext.${extensionId}`
          i18n.addResourceBundle(language, ns, resources, true, true)
          return track((): void => {
            i18n.removeResourceBundle(language, ns)
          })
        },
        theme: (name: string, definition: ExtensionThemeDefinition): DisposeFn => {
          const qualified: string = qualifyExtensionName(extensionId, name)
          const entry: RegisteredTheme = {
            id: qualified,
            extensionId,
            name,
            label: definition.label ?? name,
            description: definition.description,
            tokens: definition.tokens,
            darkTokens: definition.darkTokens
          }
          this.themes.set(qualified, entry)
          const styleEl: HTMLStyleElement | null = injectThemeStyle(
            extensionId,
            qualified,
            definition
          )
          this.invalidateSnapshot()
          return track((): void => {
            styleEl?.remove()
            if (this.themes.get(qualified) === entry) {
              this.themes.delete(qualified)
              this.invalidateSnapshot()
            }
          })
        },
        settings: (definition: ExtensionSettingsDefinition): DisposeFn => {
          this.settingsSchemas.set(extensionId, definition)
          this.invalidateSnapshot()
          return track((): void => {
            if (this.settingsSchemas.get(extensionId) === definition) {
              this.settingsSchemas.delete(extensionId)
              this.invalidateSnapshot()
            }
          })
        }
      },
      read: {
        getProject: (): ExtensionProjectSnapshot | null => this.currentProject,
        getStory: (): IdentifiedStoryData | null => {
          const story: IdentifiedStoryData | null = this.editorBridge?.getStory() ?? null
          return story ? structuredClone(story) : null
        },
        getSelection: (): {
          readonly snippetId: string | null
          readonly snippet: IdentifiedSnippetData | null
          readonly snippetIds: readonly string[]
        } => {
          const sel = this.editorBridge?.getSelection() ?? { snippetId: null, snippet: null }
          return {
            snippetId: sel.snippetId,
            snippet: sel.snippet ? structuredClone(sel.snippet) : null,
            snippetIds:
              this.editorBridge?.getSelectedSnippetIds?.() ?? (sel.snippetId ? [sel.snippetId] : [])
          }
        },
        getPlaybackState: (): ExtensionPlaybackState => this.currentPlayback
      },
      editor: {
        get isAvailable(): boolean {
          return this.getStory() !== null
        },
        getStory: (): IdentifiedStoryData | null => {
          const story: IdentifiedStoryData | null = this.editorBridge?.getStory() ?? null
          return story ? structuredClone(story) : null
        },
        getSelection: (): {
          readonly snippetId: string | null
          readonly snippet: IdentifiedSnippetData | null
          readonly snippetIds: readonly string[]
        } => {
          const sel = this.editorBridge?.getSelection() ?? { snippetId: null, snippet: null }
          return {
            snippetId: sel.snippetId,
            snippet: sel.snippet ? structuredClone(sel.snippet) : null,
            snippetIds:
              this.editorBridge?.getSelectedSnippetIds?.() ?? (sel.snippetId ? [sel.snippetId] : [])
          }
        },
        batch: (mutate: (draft: StoryEditBuilder) => void): boolean => {
          const bridge: ExtensionEditorBridge | null = this.editorBridge
          const current: IdentifiedStoryData | null = bridge?.getStory() ?? null
          if (!bridge || !current) return false
          const builder = createStoryEditBuilder(current)
          mutate(builder)
          if (!builder.dirty) return false
          bridge.commitStory(builder.story)
          syncRequiresIfUsed(builder.story)
          return true
        },
        appendSnippet: (snippet: SnippetInput): string | null => {
          const bridge: ExtensionEditorBridge | null = this.editorBridge
          const current: IdentifiedStoryData | null = bridge?.getStory() ?? null
          if (!bridge || !current) return null
          const builder = createStoryEditBuilder(current)
          const insertedId: string = builder.append(snippet)
          bridge.commitStory(builder.story)
          syncRequiresIfUsed(builder.story)
          return insertedId
        },
        removeSnippet: (snippetId: string): boolean => {
          const bridge: ExtensionEditorBridge | null = this.editorBridge
          const current: IdentifiedStoryData | null = bridge?.getStory() ?? null
          if (!bridge || !current) return false
          const builder = createStoryEditBuilder(current)
          const removed: boolean = builder.remove(snippetId)
          if (removed) bridge.commitStory(builder.story)
          return removed
        },
        selectSnippet: (snippetId: string | null): void => {
          this.editorBridge?.selectSnippet(snippetId)
        },
        selectSnippets: (snippetIds: readonly string[]): void => {
          this.editorBridge?.selectSnippets?.(snippetIds)
        },
        getSelectedSnippetIds: (): readonly string[] => {
          const selection = this.editorBridge?.getSelection() ?? { snippetId: null, snippet: null }
          return (
            this.editorBridge?.getSelectedSnippetIds?.() ??
            (selection.snippetId ? [selection.snippetId] : [])
          )
        },
        playbackCommand: (
          command: 'play' | 'pause' | 'stop' | 'seek',
          snippetId?: string
        ): void => {
          this.editorBridge?.playbackCommand?.(command, snippetId)
        }
      },
      project: {
        addRequirement: addProjectRequirement,
        removeRequirement: async (): Promise<boolean> => {
          const project: ExtensionProjectSnapshot | null = this.currentProject
          if (!project) return false
          const session: number = this.projectSessionId
          const existing: readonly ProjectExtensionRequirement[] = project.metadata.requires ?? []
          const filtered: ProjectExtensionRequirement[] = existing.filter(
            (item: ProjectExtensionRequirement): boolean => item.id !== extensionId
          )
          if (filtered.length === existing.length) return false
          const nextMetadata: ProjectMetadata = {
            ...project.metadata,
            requires: filtered.length > 0 ? filtered : undefined
          }
          await setProjectMetadata(project.name, nextMetadata)
          if (this.projectSessionId === session && this.currentProject?.name === project.name) {
            this.currentProject = { ...this.currentProject, metadata: nextMetadata }
          }
          return true
        },
        importAsset: async (
          kind: Exclude<ProjectAssetKind, 'models'>,
          sourcePath: string
        ): Promise<{ readonly key: string; readonly assets: ProjectAssets }> => {
          const project: ExtensionProjectSnapshot | null = this.currentProject
          if (!project) throw new Error('No active project available')
          const session: number = this.projectSessionId
          const result = await this.runEditorProjectMutation(
            (): Promise<{ readonly key: string; readonly assets: ProjectAssets }> =>
              importProjectAsset(project.name, kind, sourcePath)
          )
          if (this.projectSessionId === session && this.currentProject?.name === project.name) {
            this.updateProjectAssets(project.name, result.assets)
          }
          return { key: result.key, assets: result.assets }
        },
        importAssetBytes: async (
          kind: Exclude<ProjectAssetKind, 'models'>,
          fileName: string,
          bytes: Uint8Array
        ): Promise<{ readonly key: string; readonly assets: ProjectAssets }> => {
          const project: ExtensionProjectSnapshot | null = this.currentProject
          if (!project) throw new Error('No active project available')
          const session: number = this.projectSessionId
          const result = await this.runEditorProjectMutation(
            (): Promise<{ readonly key: string; readonly assets: ProjectAssets }> =>
              importProjectAssetBytes(project.name, kind, fileName, bytes)
          )
          if (this.projectSessionId === session && this.currentProject?.name === project.name) {
            this.updateProjectAssets(project.name, result.assets)
          }
          return result
        },
        renameAsset: async (kind, oldKey, newKey): Promise<ProjectAssets> => {
          const project = requireCurrentProject(this.currentProject)
          const bridge = this.editorBridge
          const assets = await this.runEditorProjectMutation(
            (): Promise<ProjectAssets> =>
              bridge?.renameAsset
                ? bridge.renameAsset(project.name, kind, oldKey, newKey)
                : renameProjectAsset(project.name, kind, oldKey, newKey)
          )
          this.updateProjectAssets(project.name, assets)
          return assets
        },
        deleteAsset: async (kind, key): Promise<ProjectAssets> => {
          const project = requireCurrentProject(this.currentProject)
          if (this.editorBridge?.hasAssetReference?.(kind, key)) {
            throw new Error('Cannot delete an asset referenced by the current story')
          }
          const assets = await this.runEditorProjectMutation(async (): Promise<ProjectAssets> => {
            if (this.editorBridge?.hasAssetReference?.(kind, key)) {
              throw new Error('Cannot delete an asset referenced by the current story')
            }
            const references = await getProjectAssetReferences(project.name, kind, key)
            if (references.length > 0) {
              throw new Error('Cannot delete an asset referenced by the project story')
            }
            return deleteProjectAsset(project.name, kind, key)
          })
          this.updateProjectAssets(project.name, assets)
          return assets
        },
        getAssetReferences: async (kind, key) => {
          const project = requireCurrentProject(this.currentProject)
          return getProjectAssetReferences(project.name, kind, key)
        },
        registerModel: async (modelId, key, name): Promise<ProjectAssets> => {
          const project = requireCurrentProject(this.currentProject)
          const result = await this.runEditorProjectMutation(() =>
            registerProjectModel(project.name, modelId, key, name)
          )
          this.updateProjectAssets(project.name, result.assets)
          return result.assets
        },
        getStory: async (): Promise<IdentifiedStoryData> => {
          const project = requireCurrentProject(this.currentProject)
          return normalizeStoryIds(await getProjectStory(project.name))
        },
        setStory: async (story): Promise<void> => {
          const project = requireCurrentProject(this.currentProject)
          const session: number = this.projectSessionId
          await this.runEditorProjectMutation(async (): Promise<void> => {
            await setProjectStory(project.name, story)
            if (this.projectSessionId === session && this.currentProject?.name === project.name) {
              this.editorBridge?.commitStory(normalizeStoryIds(story))
            }
          })
        },
        getAssets: async (): Promise<ProjectAssets> => {
          const project = requireCurrentProject(this.currentProject)
          return getProjectAssets(project.name)
        },
        setAssets: async (assets): Promise<void> => {
          const project = requireCurrentProject(this.currentProject)
          await this.runEditorProjectMutation(() => setProjectAssets(project.name, assets))
          this.updateProjectAssets(project.name, assets)
        }
      },
      projects: {
        list: async (): Promise<readonly string[]> => getProjects(),
        create: async (name): Promise<void> => {
          await createProject(name)
          await this.notifyProjectsChanged()
        },
        rename: async (name, nextName): Promise<void> => {
          await renameProject(name, nextName)
          await this.notifyProjectsChanged()
        },
        delete: async (name): Promise<void> => {
          await deleteProject(name)
          await this.notifyProjectsChanged()
        },
        getMetadata: (name): Promise<ProjectMetadata | null> => getProjectMetadata(name),
        updateMetadata: async (name, patch: ProjectMetadataPatch): Promise<ProjectMetadata> => {
          const metadata: ProjectMetadata = await patchProjectMetadata(name, patch)
          if (this.currentProject?.name === name) {
            this.currentProject = { ...this.currentProject, metadata }
          }
          await this.notifyProjectsChanged()
          this.emit('project:metadata:change', { projectName: name, metadata })
          return metadata
        },
        setPinned: async (name, pinned): Promise<void> => {
          const metadata: ProjectMetadata = await patchProjectMetadata(name, { pinned })
          if (this.currentProject?.name === name) {
            this.currentProject = { ...this.currentProject, metadata }
          }
          await this.notifyProjectsChanged()
          this.emit('project:metadata:change', { projectName: name, metadata })
        }
      },
      models: {
        list: getModelRegistry,
        import: importGlobalModel,
        rename: renameGlobalModel,
        delete: deleteGlobalModel,
        getReferences: getModelReferences
      },
      onlineModels: {
        list: async (refresh = false) => listSekaiModels(refresh),
        preparePreview: prepareSekaiModelPreview,
        download: downloadSekaiModel,
        onProgress: async (handler) => {
          let disposed: boolean = false
          let unlisten: UnlistenFn | null = null
          const dispose: DisposeFn = track((): void => {
            disposed = true
            unlisten?.()
            unlisten = null
          })
          try {
            const registered: UnlistenFn = await onSekaiModelDownloadProgress(handler)
            if (disposed) registered()
            else unlisten = registered
          } catch (error: unknown) {
            dispose()
            throw error
          }
          return dispose
        }
      },
      archives: {
        inspect: inspectProjectArchive,
        import: async (path, conflict) => {
          const result = await importProjectArchive(path, conflict)
          await this.notifyProjectsChanged()
          return result
        },
        export: exportProjectArchive
      },
      app: {
        getVersion,
        getLanguage: (): string => i18n.resolvedLanguage ?? i18n.language,
        getPlatform: (): 'desktop' | 'android' | 'ios' | 'web' => {
          const platform = getRuntimePlatform()
          return platform === 'unknown' ? 'web' : platform
        }
      },
      events: {
        on: <TEvent extends ExtensionEventName>(
          event: TEvent,
          listener: (payload: ExtensionEventMap[TEvent]) => void
        ): DisposeFn => {
          let set = this.eventListeners.get(event)
          if (!set) {
            set = new Set()
            this.eventListeners.set(event, set)
          }
          const entry: EventListenerEntry<TEvent> = { extensionId, listener }
          set.add(entry as EventListenerEntry)
          return track((): void => {
            set?.delete(entry as EventListenerEntry)
          })
        }
      },
      storage: {
        extension: extensionStore,
        project: (projectName?: string): ExtensionKeyValueStore => {
          const resolvedName: string | undefined = projectName ?? this.currentProject?.name
          if (!resolvedName) {
            throw new Error('No active project available for project-scoped extension storage')
          }
          return createStorageStore(extensionId, resolvedName)
        }
      },
      settings: {
        get: async <TValue = unknown>(key: string): Promise<TValue | undefined> => {
          const stored = await extensionStore.get<unknown>(`${SETTINGS_STORAGE_PREFIX}${key}`)
          const field: ExtensionSettingField | undefined = this.settingsSchemas
            .get(extensionId)
            ?.fields.find((item: ExtensionSettingField): boolean => item.key === key)
          if (stored !== undefined) {
            if (!field || isValidSettingValue(field, stored)) {
              return stored as TValue
            }
            return field.defaultValue as TValue
          }
          return field?.defaultValue as TValue | undefined
        },
        set: async (key: string, value: unknown): Promise<void> => {
          await extensionStore.set(`${SETTINGS_STORAGE_PREFIX}${key}`, value)
        },
        getAll: async (): Promise<Record<string, unknown>> => {
          const all: Record<string, unknown> = await extensionStore.getAll()
          const result: Record<string, unknown> = {}
          const schema = this.settingsSchemas.get(extensionId)
          const fieldByKey = new Map<string, ExtensionSettingField>()
          if (schema) {
            for (const field of schema.fields) {
              fieldByKey.set(field.key, field)
              result[field.key] = field.defaultValue
            }
          }
          for (const [k, v] of Object.entries(all)) {
            if (k.startsWith(SETTINGS_STORAGE_PREFIX)) {
              const settingKey: string = k.slice(SETTINGS_STORAGE_PREFIX.length)
              const field: ExtensionSettingField | undefined = fieldByKey.get(settingKey)
              if (!field || isValidSettingValue(field, v)) {
                result[settingKey] = v
              }
            }
          }
          return result
        }
      },
      ui: {
        notify: (message: string, options?: { variant?: 'info' | 'success' | 'error' }): void => {
          const variant = options?.variant ?? 'info'
          if (this.uiBridge) {
            this.uiBridge.notify(message, variant)
          } else {
            logger.info('extensions.notify', { extensionId, variant, message })
          }
        },
        confirm: async (options): Promise<boolean> => {
          if (this.uiBridge) {
            return this.uiBridge.confirm(options)
          }
          return typeof window !== 'undefined' ? window.confirm(options.title) : false
        },
        openDialog: (options: ExtensionDialogOptions): { readonly close: () => void } => {
          this.dialogNonce += 1
          const dialogId: number = this.dialogNonce
          const close = (): void => {
            if (this.activeDialog?.id === dialogId) {
              this.activeDialog = null
              this.invalidateSnapshot()
            }
          }
          this.activeDialog = { id: dialogId, extensionId, options, close }
          this.invalidateSnapshot()
          track(close)
          return { close }
        },
        pickFile: async (options = {}): Promise<ExtensionPickedFile | null> => {
          const input = document.createElement('input')
          input.type = 'file'
          input.accept = options.accept ?? ''
          input.multiple = false
          const files = await chooseBrowserFiles(input)
          return files[0] ? readPickedFile(files[0]) : null
        },
        pickFiles: async (options = {}): Promise<readonly ExtensionPickedFile[]> => {
          const input = document.createElement('input')
          input.type = 'file'
          input.accept = options.accept ?? ''
          input.multiple = true
          const files = await chooseBrowserFiles(input, true)
          return Promise.all(files.map(readPickedFile))
        },
        saveFile: async (
          fileName,
          bytes,
          mimeType = 'application/octet-stream'
        ): Promise<boolean> => {
          const blob =
            bytes instanceof Blob ? bytes : new Blob([bytes as BlobPart], { type: mimeType })
          const url = URL.createObjectURL(blob)
          const anchor = document.createElement('a')
          anchor.href = url
          anchor.download = fileName
          anchor.click()
          window.setTimeout((): void => URL.revokeObjectURL(url), 1000)
          return true
        }
      },
      net: {
        fetch: async (url, init) => {
          if (init?.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError')
          }
          const requestId: string = crypto.randomUUID()
          const requestBody = init?.body
          const bodyBase64 =
            requestBody instanceof ArrayBuffer
              ? encodeBase64(new Uint8Array(requestBody))
              : requestBody instanceof Uint8Array
                ? encodeBase64(requestBody)
                : undefined
          const rawPromise = extensionHttpFetch({
            url,
            method: init?.method,
            headers: init?.headers,
            body: typeof requestBody === 'string' ? requestBody : undefined,
            bodyBase64,
            responseType: init?.responseType,
            timeoutMs: init?.timeoutMs,
            requestId
          })
          const raw = init?.signal
            ? await new Promise<Awaited<typeof rawPromise>>((resolve, reject): void => {
                const onAbort = (): void => {
                  void abortExtensionHttpRequest(requestId).catch((): void => undefined)
                  reject(new DOMException('Aborted', 'AbortError'))
                }
                init.signal?.addEventListener('abort', onAbort, { once: true })
                rawPromise.then(
                  (value): void => {
                    init.signal?.removeEventListener('abort', onAbort)
                    resolve(value)
                  },
                  (err: unknown): void => {
                    init.signal?.removeEventListener('abort', onAbort)
                    reject(err)
                  }
                )
              })
            : await rawPromise
          return {
            status: raw.status,
            ok: raw.ok,
            headers: raw.headers,
            text: async (): Promise<string> => raw.body,
            json: async <T = unknown>(): Promise<T> => JSON.parse(raw.body) as T,
            bytes: async (): Promise<Uint8Array> =>
              raw.bodyBase64 ? decodeBase64(raw.bodyBase64) : new TextEncoder().encode(raw.body),
            arrayBuffer: async (): Promise<ArrayBuffer> => {
              const bytes = raw.bodyBase64
                ? decodeBase64(raw.bodyBase64)
                : new TextEncoder().encode(raw.body)
              return bytes.buffer.slice(
                bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength
              ) as ArrayBuffer
            }
          }
        },
        fetchStream: async (url, init, handlers): Promise<void> => {
          if (init?.responseType === 'bytes' && !handlers.onBytes) {
            throw new Error('responseType "bytes" requires an onBytes handler')
          }
          if (init?.responseType !== 'bytes' && !handlers.onChunk) {
            throw new Error('Text streaming requires an onChunk handler')
          }
          if (init?.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError')
          }
          const streamId: string = crypto.randomUUID()
          let unlisten: UnlistenFn | null = null
          let settled = false

          await new Promise<void>((resolve, reject): void => {
            const finish = (result?: { readonly error: unknown }): void => {
              if (settled) return
              settled = true
              unlisten?.()
              unlisten = null
              init?.signal?.removeEventListener('abort', onAbort)
              if (result) reject(result.error)
              else resolve()
            }

            const onAbort = (): void => {
              void abortExtensionHttpRequest(streamId).catch((): void => undefined)
              finish({ error: new DOMException('Aborted', 'AbortError') })
            }
            const fail = (error: unknown): void => {
              void abortExtensionHttpRequest(streamId).catch((): void => undefined)
              finish({ error })
            }
            init?.signal?.addEventListener('abort', onAbort, { once: true })

            void listen<ExtensionHttpStreamPayload>(
              EXTENSION_HTTP_STREAM_EVENT,
              (event: TauriEvent<ExtensionHttpStreamPayload>): void => {
                const payload = event.payload
                if (payload.streamId !== streamId || settled) return
                try {
                  if (payload.kind === 'headers') {
                    handlers.onHeaders?.({
                      status: payload.status ?? 200,
                      ok: Boolean(payload.ok),
                      headers: payload.headers ?? {}
                    })
                  } else if (payload.kind === 'chunk') {
                    if (init?.responseType === 'bytes') {
                      if (typeof payload.chunkBase64 !== 'string') {
                        fail(new Error('Invalid binary stream chunk'))
                        return
                      }
                      handlers.onBytes?.(decodeBase64(payload.chunkBase64))
                    } else if (typeof payload.chunk === 'string') {
                      handlers.onChunk?.(payload.chunk)
                    } else {
                      fail(new Error('Invalid text stream chunk'))
                      return
                    }
                  } else if (payload.kind === 'done') {
                    finish()
                  } else if (payload.kind === 'error') {
                    finish({ error: new Error(payload.error || 'Stream error') })
                  }
                } catch (error: unknown) {
                  fail(error)
                }
              }
            )
              .then((dispose: UnlistenFn): void => {
                if (settled) {
                  dispose()
                  return
                }
                unlisten = dispose
                void extensionHttpFetchStream(streamId, {
                  url,
                  method: init?.method,
                  headers: init?.headers,
                  body: typeof init?.body === 'string' ? init.body : undefined,
                  bodyBase64:
                    init?.body instanceof ArrayBuffer
                      ? encodeBase64(new Uint8Array(init.body))
                      : init?.body instanceof Uint8Array
                        ? encodeBase64(init.body)
                        : undefined,
                  responseType: init?.responseType,
                  timeoutMs: init?.timeoutMs
                }).catch((err: unknown): void => {
                  finish({ error: err })
                })
              })
              .catch((err: unknown): void => {
                finish({ error: err })
              })
          })
        }
      },
      pixi,
      t: (key: string, options?: Record<string, unknown>): string => {
        const ns = `ext.${extensionId}`
        return i18n.t(key, { ns, defaultValue: key, ...options })
      }
    }
  }

  private emit<TEvent extends ExtensionEventName>(
    event: TEvent,
    payload: ExtensionEventMap[TEvent]
  ): void {
    const set = this.eventListeners.get(event)
    if (!set || set.size === 0) return
    for (const entry of [...set]) {
      try {
        entry.listener(payload)
      } catch (error: unknown) {
        logger.error('extensions.event_listener_failed', {
          extensionId: entry.extensionId,
          event,
          error: describeError(error)
        })
      }
    }
  }

  private invalidateSnapshot(): void {
    this.cachedSnapshot = null
    for (const listener of [...this.snapshotListeners]) {
      try {
        listener()
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
}

function isValidSettingValue(field: ExtensionSettingField, value: unknown): boolean {
  switch (field.type) {
    case 'string':
    case 'password':
      return typeof value === 'string'
    case 'select':
      return (
        typeof value === 'string' &&
        (!field.options ||
          field.options.length === 0 ||
          field.options.some((option): boolean => option.value === value))
      )
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
  }
}

function createStorageStore(extensionId: string, projectName?: string): ExtensionKeyValueStore {
  return {
    async get<TValue = unknown>(key: string): Promise<TValue | undefined> {
      const data = await getExtensionStorage(extensionId, projectName)
      return data[key] as TValue | undefined
    },
    async set(key: string, value: unknown): Promise<void> {
      await patchExtensionStorage(extensionId, { [key]: value }, [], projectName)
    },
    async delete(key: string): Promise<void> {
      await patchExtensionStorage(extensionId, {}, [key], projectName)
    },
    async keys(): Promise<string[]> {
      const data = await getExtensionStorage(extensionId, projectName)
      return Object.keys(data)
    },
    async getAll(): Promise<Record<string, unknown>> {
      return getExtensionStorage(extensionId, projectName)
    }
  }
}

function collectSnippetIds(snippets: readonly IdentifiedSnippetData[], target: Set<string>): void {
  for (const snippet of snippets) {
    target.add(snippet.id)
    if (snippet.type === 'Parallel') {
      collectSnippetIds(snippet.snippets, target)
    }
  }
}

function deduplicateSnippetTree(
  snippet: IdentifiedSnippetData,
  usedIds: Set<string>
): IdentifiedSnippetData {
  let id: string = snippet.id
  while (usedIds.has(id)) {
    id = crypto.randomUUID()
  }
  usedIds.add(id)
  if (snippet.type === 'Parallel') {
    return {
      ...snippet,
      id,
      snippets: snippet.snippets.map(
        (child: IdentifiedSnippetData): IdentifiedSnippetData =>
          deduplicateSnippetTree(child, usedIds)
      )
    }
  }
  return id === snippet.id ? snippet : { ...snippet, id }
}

function requireCurrentProject(project: ExtensionProjectSnapshot | null): ExtensionProjectSnapshot {
  if (!project) throw new Error('No active project available')
  return project
}

function chooseBrowserFiles(input: HTMLInputElement, multiple = false): Promise<readonly File[]> {
  return new Promise((resolve) => {
    input.multiple = multiple
    input.style.display = 'none'
    document.body.appendChild(input)
    let settled = false
    const finish = (files: readonly File[]): void => {
      if (settled) return
      settled = true
      input.remove()
      window.removeEventListener('focus', onFocus)
      resolve(files)
    }
    const onFocus = (): void => {
      window.setTimeout((): void => finish(Array.from(input.files ?? [])), 250)
    }
    input.addEventListener('change', (): void => finish(Array.from(input.files ?? [])), {
      once: true
    })
    input.addEventListener('cancel', (): void => finish([]), { once: true })
    window.addEventListener('focus', onFocus, { once: true })
    input.click()
  })
}

async function readPickedFile(file: File): Promise<ExtensionPickedFile> {
  return {
    name: file.name,
    type: file.type,
    size: file.size,
    bytes: new Uint8Array(await file.arrayBuffer())
  }
}

function createStoryEditBuilder(
  initial: IdentifiedStoryData
): StoryEditBuilder & { dirty: boolean } {
  let current: IdentifiedStoryData = structuredClone(initial)
  let dirty = false

  const normalizeUniqueSnippet = (snippet: SnippetInput): IdentifiedSnippetData => {
    const usedIds = new Set<string>()
    collectSnippetIds(current.snippets, usedIds)
    const normalized: IdentifiedSnippetData = normalizeStoryIds({
      version: 1,
      snippets: [snippet]
    }).snippets[0]
    return deduplicateSnippetTree(normalized, usedIds)
  }

  const mutateParallel = (
    parallelId: string,
    mutateChildren: (children: readonly IdentifiedSnippetData[]) => IdentifiedSnippetData[] | null
  ): boolean => {
    let changed = false
    const visit = (snippets: readonly IdentifiedSnippetData[]): IdentifiedSnippetData[] => {
      let listChanged = false
      const next = snippets.map((snippet): IdentifiedSnippetData => {
        if (snippet.id === parallelId && snippet.type === 'Parallel') {
          const children = mutateChildren(snippet.snippets)
          if (children === null) return snippet
          changed = true
          listChanged = true
          return { ...snippet, snippets: children }
        }
        if (snippet.type !== 'Parallel') return snippet
        const children = visit(snippet.snippets)
        if (children === snippet.snippets) return snippet
        listChanged = true
        return { ...snippet, snippets: children }
      })
      return listChanged ? next : (snippets as IdentifiedSnippetData[])
    }

    const snippets = visit(current.snippets)
    if (changed) {
      current = { ...current, snippets }
      dirty = true
    }
    return changed
  }

  return {
    get story(): IdentifiedStoryData {
      return current
    },
    get dirty(): boolean {
      return dirty
    },
    append(snippet: SnippetInput): string {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      current = { ...current, snippets: [...current.snippets, normalized] }
      dirty = true
      return normalized.id
    },
    insertAt(index: number, snippet: SnippetInput): string {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      const clamped: number = Math.max(0, Math.min(index, current.snippets.length))
      const next: IdentifiedSnippetData[] = [...current.snippets]
      next.splice(clamped, 0, normalized)
      current = { ...current, snippets: next }
      dirty = true
      return normalized.id
    },
    update(
      snippetId: string,
      updater: (node: IdentifiedSnippetData) => IdentifiedSnippetData
    ): boolean {
      let updated = false
      const visit = (list: readonly IdentifiedSnippetData[]): IdentifiedSnippetData[] =>
        list.map((item: IdentifiedSnippetData): IdentifiedSnippetData => {
          if (item.id === snippetId) {
            updated = true
            return updater(item)
          }
          if (item.type === 'Parallel') {
            return { ...item, snippets: visit(item.snippets) }
          }
          return item
        })
      const nextSnippets = visit(current.snippets)
      if (updated) {
        current = { ...current, snippets: nextSnippets }
        dirty = true
      }
      return updated
    },
    remove(snippetId: string): boolean {
      let removed = false
      const visit = (list: readonly IdentifiedSnippetData[]): IdentifiedSnippetData[] => {
        const out: IdentifiedSnippetData[] = []
        for (const item of list) {
          if (item.id === snippetId) {
            removed = true
            continue
          }
          if (item.type === 'Parallel') {
            out.push({ ...item, snippets: visit(item.snippets) })
          } else {
            out.push(item)
          }
        }
        return out
      }
      const nextSnippets = visit(current.snippets)
      if (removed) {
        current = { ...current, snippets: nextSnippets }
        dirty = true
      }
      return removed
    },
    appendToParallel(parallelId: string, snippet: SnippetInput): string | null {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      const changed: boolean = mutateParallel(parallelId, (children) => [...children, normalized])
      return changed ? normalized.id : null
    },
    insertIntoParallelAt(parallelId: string, index: number, snippet: SnippetInput): string | null {
      const normalized: IdentifiedSnippetData = normalizeUniqueSnippet(snippet)
      const changed: boolean = mutateParallel(parallelId, (children) => {
        const insertionIndex: number = Number.isFinite(index)
          ? Math.max(0, Math.min(Math.trunc(index), children.length))
          : children.length
        const next: IdentifiedSnippetData[] = [...children]
        next.splice(insertionIndex, 0, normalized)
        return next
      })
      return changed ? normalized.id : null
    },
    updateInParallel(
      parallelId: string,
      snippetId: string,
      updater: (snippet: IdentifiedSnippetData) => IdentifiedSnippetData
    ): boolean {
      return mutateParallel(parallelId, (children) => {
        const index: number = children.findIndex((snippet) => snippet.id === snippetId)
        if (index < 0) return null
        const next: IdentifiedSnippetData[] = [...children]
        next[index] = updater(next[index])
        return next
      })
    },
    removeFromParallel(parallelId: string, snippetId: string): boolean {
      return mutateParallel(parallelId, (children) => {
        const next: IdentifiedSnippetData[] = children.filter(
          (snippet): boolean => snippet.id !== snippetId
        )
        return next.length === children.length ? null : next
      })
    },
    replaceStory(nextStory: StoryInput | IdentifiedStoryData): void {
      current = normalizeStoryIds(nextStory)
      dirty = true
    }
  }
}

function storyUsesExtension(
  snippets: readonly IdentifiedSnippetData[],
  extensionId: string
): boolean {
  const prefix = `ext.${extensionId}/`
  for (const snippet of snippets) {
    if (snippet.type === 'ext' && snippet.extension === extensionId) return true
    if (
      snippet.type === 'ApplyEffect' &&
      snippet.data.effect.type === 'Ext' &&
      snippet.data.effect.name.startsWith(prefix)
    ) {
      return true
    }
    if (snippet.type === 'Parallel' && storyUsesExtension(snippet.snippets, extensionId)) {
      return true
    }
  }
  return false
}

function injectThemeStyle(
  extensionId: string,
  themeId: string,
  definition: ExtensionThemeDefinition
): HTMLStyleElement | null {
  if (typeof document === 'undefined') return null
  const lightRules: string = formatTokenRules(definition.tokens)
  const darkRules: string = definition.darkTokens ? formatTokenRules(definition.darkTokens) : ''
  const cssParts: string[] = []
  if (lightRules) cssParts.push(`:root {\n${lightRules}\n}`)
  if (darkRules) cssParts.push(`.dark {\n${darkRules}\n}`)
  if (cssParts.length === 0) return null

  const styleEl: HTMLStyleElement = document.createElement('style')
  styleEl.dataset.extId = extensionId
  styleEl.dataset.extTheme = themeId
  styleEl.textContent = cssParts.join('\n')
  document.head.appendChild(styleEl)
  return styleEl
}

function formatTokenRules(tokens: Readonly<Record<string, string | undefined>>): string {
  return Object.entries(tokens)
    .filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === 'string' && entry[0].startsWith('--')
    )
    .map(([key, value]: [string, string]): string => `  ${key}: ${value};`)
    .join('\n')
}

function sortByDependencies(extensions: readonly InstalledExtension[]): InstalledExtension[] {
  const byId = new Map<string, InstalledExtension>()
  for (const ext of extensions) byId.set(ext.manifest.id, ext)
  const visited = new Set<string>()
  const visiting = new Set<string>()
  const result: InstalledExtension[] = []

  const visit = (ext: InstalledExtension): void => {
    const id: string = ext.manifest.id
    if (visited.has(id) || visiting.has(id)) return
    visiting.add(id)
    for (const rawReq of ext.manifest.require) {
      const depId: string = rawReq.split('@')[0] ?? ''
      const dep: InstalledExtension | undefined = byId.get(depId)
      if (dep) visit(dep)
    }
    visiting.delete(id)
    visited.add(id)
    result.push(ext)
  }

  for (const ext of extensions) visit(ext)
  return result
}

function runDisposersSafely(extensionId: string, disposers: readonly DisposeFn[]): void {
  for (let i = disposers.length - 1; i >= 0; i -= 1) {
    try {
      disposers[i]()
    } catch (error: unknown) {
      logger.warn('extensions.cleanup_failed', {
        extensionId,
        error: describeError(error)
      })
    }
  }
}

function scheduleIdle(callback: () => void): void {
  if (typeof window !== 'undefined' && 'requestIdleCallback' in window) {
    window.requestIdleCallback((): void => callback())
    return
  }
  globalThis.setTimeout(callback, 0)
}

export const extensionHost = new ExtensionHost()

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
