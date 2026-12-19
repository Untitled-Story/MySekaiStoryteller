import type * as PixiNamespace from 'pixi.js'
import { listen, type Event as TauriEvent, type UnlistenFn } from '@tauri-apps/api/event'
import { describeError, logger } from '@/lib/logger'
import { localAssetUrl } from '@/lib/projectAssetUrl'
import { getProjects } from '@/project/api'
import { PROJECTS_CHANGED_BROWSER_EVENT } from '@/project/archive'
import type { ProjectAssets } from '@/project/assets'
import type { ProjectExtensionRequirement, ProjectMetadata } from '@/project/metadata'
import type { IdentifiedSnippetData, IdentifiedStoryData } from '@/story'
import { EXTENSIONS_CHANGED_EVENT, EXTENSION_STORAGE_CHANGED_EVENT, listExtensions } from './api'
import { satisfiesSemverRange } from './semver'
import { createExtensionApi } from './extensionApi/createExtensionApi'
import type {
  ExtensionApiHostContext,
  ExtensionEditorBridge,
  ExtensionUiBridge
} from './extensionApi/context'
export type { ExtensionEditorBridge, ExtensionUiBridge } from './extensionApi/context'
import {
  type DisposeFn,
  type ExtensionActivateReturn,
  type ExtensionApi,
  type ExtensionDialogOptions,
  type ExtensionEventMap,
  type ExtensionEventName,
  type ExtensionModule,
  type ExtensionPlaybackState,
  type ExtensionProjectSnapshot,
  type ExtensionRuntimeRecord,
  type ExtensionSettingsDefinition,
  type ExtensionSlotId,
  type ExtensionWindowTarget,
  type InstalledExtension,
  type MissingExtensionRequirement,
  type RegisteredCommand,
  type RegisteredPage,
  type RegisteredSlot,
  type RegisteredSnippetTemplate,
  type RegisteredTheme
} from './types'

export const EXTENSION_ASSETS_CHANGED_BROWSER_EVENT = 'extension-assets-changed'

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
    const hostContext: ExtensionApiHostContext = {
      windowTarget: this.windowTarget,
      commands: this.commands,
      pages: this.pages,
      slots: this.slots,
      snippetTemplates: this.snippetTemplates,
      themes: this.themes,
      settingsSchemas: this.settingsSchemas,
      qualifyName: (extensionId: string, localName: string): string =>
        qualifyExtensionName(extensionId, localName),
      getCurrentProject: (): ExtensionProjectSnapshot | null => this.currentProject,
      getProjectSessionId: (): number => this.projectSessionId,
      getCurrentPlayback: (): ExtensionPlaybackState => this.currentPlayback,
      getEditorBridge: (): ExtensionEditorBridge | null => this.editorBridge,
      getUiBridge: (): ExtensionUiBridge | null => this.uiBridge,
      getExports: (extensionId: string): Record<string, unknown> | undefined =>
        this.active.get(extensionId)?.exports,
      getSnapshot: (): ExtensionHostSnapshot => this.getSnapshot(),
      invalidateSnapshot: (): void => this.invalidateSnapshot(),
      updateCurrentProjectMetadata: (
        projectName: string,
        sessionId: number,
        metadata: ProjectMetadata
      ): void => {
        if (this.projectSessionId !== sessionId || this.currentProject?.name !== projectName) return
        this.currentProject = { ...this.currentProject, metadata }
      },
      updateProjectMetadata: (projectName: string, metadata: ProjectMetadata): void => {
        if (this.currentProject?.name !== projectName) return
        this.currentProject = { ...this.currentProject, metadata }
      },
      emitProjectMetadataChanged: (projectName: string, metadata: ProjectMetadata): void => {
        this.emit('project:metadata:change', { projectName, metadata })
      },
      updateProjectAssets: (projectName: string, assets: ProjectAssets): void =>
        this.updateProjectAssets(projectName, assets),
      notifyProjectsChanged: (): Promise<void> => this.notifyProjectsChanged(),
      openDialog: (extensionId: string, options: ExtensionDialogOptions) =>
        this.openDialog(extensionId, options),
      registerEventListener: <TEvent extends ExtensionEventName>(
        extensionId: string,
        event: TEvent,
        listener: (payload: ExtensionEventMap[TEvent]) => void
      ): DisposeFn => this.registerEventListener(extensionId, event, listener)
    }

    return createExtensionApi(installed, disposers, pixi, hostContext)
  }

  private openDialog(
    extensionId: string,
    options: ExtensionDialogOptions
  ): { readonly close: () => void } {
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
    return { close }
  }

  private registerEventListener<TEvent extends ExtensionEventName>(
    extensionId: string,
    event: TEvent,
    listener: (payload: ExtensionEventMap[TEvent]) => void
  ): DisposeFn {
    let listeners = this.eventListeners.get(event)
    if (!listeners) {
      listeners = new Set()
      this.eventListeners.set(event, listeners)
    }
    const entry: EventListenerEntry<TEvent> = { extensionId, listener }
    listeners.add(entry as EventListenerEntry)
    return (): void => {
      listeners?.delete(entry as EventListenerEntry)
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
