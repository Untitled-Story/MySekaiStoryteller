import type * as PixiNamespace from 'pixi.js'
import type { ProjectAssetKind, ProjectAssets } from '@/project/assets'
import type { ProjectExtensionRequirement, ProjectMetadata } from '@/project/metadata'
import type { ModelRegistry } from '@/modelRegistry/schema'
import type {
  ExtensionSnippetData,
  ExtensionSnippetInspectorContext,
  IdentifiedSnippetData,
  IdentifiedStoryData,
  SnippetContext,
  SnippetInput,
  StoryInput,
  StorySceneState,
  StorySnippetReduceContext,
  StoryVisualEffectFactory,
  StoryVisualEffectTargetType
} from '@/story'
import type { ExtensionThemeTokenMap } from './tokens'

export const EXTENSION_API_VERSION = 1 as const

export type ExtensionWindowTarget = 'main' | 'editor' | 'player'
export type ExtensionRunAt = 'boot' | 'ready' | 'idle'

export type ExtensionManifest = {
  readonly id: string
  readonly version: string
  readonly apiVersion: number
  readonly name?: string
  readonly description?: string
  readonly author?: string
  readonly homepage?: string
  readonly match: readonly ExtensionWindowTarget[]
  readonly runAt: ExtensionRunAt
  readonly require: readonly string[]
  readonly entry: string
  readonly files: Readonly<Record<string, string>>
  readonly contributes?: unknown
}

export type InstalledExtension = {
  readonly manifest: ExtensionManifest
  readonly enabled: boolean
  readonly rootPath: string
  readonly entryPath: string
  readonly installedAt: number
  readonly updatedAt: number
  readonly source?: string
  readonly sha256?: string
  readonly isDev?: boolean
}

export type InspectedExtensionPackage = {
  readonly manifest: ExtensionManifest
  readonly sha256: string
  readonly source: string
  readonly alreadyInstalled: boolean
  readonly installedVersion?: string
  readonly isDev?: boolean
}

export type ExtensionStatus = 'active' | 'disabled' | 'error' | 'inactive'

export type ExtensionRuntimeRecord = {
  readonly installed: InstalledExtension
  readonly status: ExtensionStatus
  readonly error?: string
}

export type DisposeFn = () => void

/**
 * Named UI mount points guaranteed by the host via `data-ext-slot="<id>"`.
 */
export const EXTENSION_SLOT_IDS = [
  'main.sidebar.footer',
  'editor.toolbar.actions',
  'editor.sidebar.footer',
  'editor.inspector.footer',
  'editor.preview.overlay',
  'player.overlay'
] as const

export type ExtensionSlotId = (typeof EXTENSION_SLOT_IDS)[number]

export type ExtensionSlotContext = {
  readonly slot: ExtensionSlotId
  readonly window: ExtensionWindowTarget
  readonly projectName: string | null
  readonly selectedSnippetId: string | null
  readonly selectedSnippet: IdentifiedSnippetData | null
}

export type ExtensionPageContext = {
  readonly pageId: string
  readonly extensionId: string
  readonly window: ExtensionWindowTarget
}

export type ExtensionVfxDefinition = {
  readonly targets: readonly StoryVisualEffectTargetType[]
  readonly description?: string
  readonly schema?: unknown
  readonly factory: StoryVisualEffectFactory
}

export type ExtensionSnippetDefinition = {
  readonly label?: string
  readonly description?: string
  readonly schema?: unknown
  readonly defaultData?: unknown
  run(context: SnippetContext<ExtensionSnippetData>): Promise<void> | void
  reduce?(
    state: StorySceneState,
    snippet: ExtensionSnippetData,
    context: StorySnippetReduceContext
  ): StorySceneState
  summary?(snippet: ExtensionSnippetData): string
  mountInspector?(
    container: HTMLElement,
    context: ExtensionSnippetInspectorContext
  ): DisposeFn | void
}

export type ExtensionCommandDefinition = {
  readonly title: string
  readonly description?: string
  readonly schema?: unknown
  run(args?: unknown): Promise<void> | void
}

export type ExtensionPageDefinition = {
  readonly title: string
  readonly description?: string
  readonly order?: number
  mount(container: HTMLElement, context: ExtensionPageContext): DisposeFn | void
}

export type ExtensionSlotDefinition = {
  readonly slot: ExtensionSlotId
  readonly description?: string
  readonly order?: number
  mount(container: HTMLElement, context: ExtensionSlotContext): DisposeFn | void
  update?(container: HTMLElement, context: ExtensionSlotContext): void
}

export type ExtensionThemeDefinition = {
  readonly label?: string
  readonly description?: string
  readonly tokens: ExtensionThemeTokenMap
  readonly darkTokens?: ExtensionThemeTokenMap
}

export type ExtensionSettingFieldOption = {
  readonly value: string
  readonly label: string
}

type ExtensionSettingFieldBase = {
  readonly key: string
  readonly label: string
  readonly description?: string
  readonly placeholder?: string
}

export type ExtensionSettingField =
  | (ExtensionSettingFieldBase & {
      readonly type: 'string' | 'password'
      readonly defaultValue: string
    })
  | (ExtensionSettingFieldBase & {
      readonly type: 'select'
      readonly options?: readonly ExtensionSettingFieldOption[]
      readonly defaultValue: string
    })
  | (ExtensionSettingFieldBase & {
      readonly type: 'number'
      readonly defaultValue: number
    })
  | (ExtensionSettingFieldBase & {
      readonly type: 'boolean'
      readonly defaultValue: boolean
    })

export type ExtensionSettingsDefinition = {
  readonly description?: string
  readonly fields: readonly ExtensionSettingField[]
}

export type RegisteredCommand = {
  readonly id: string
  readonly extensionId: string
  readonly name: string
  readonly title: string
  readonly description?: string
  readonly schema?: unknown
  readonly run: (args?: unknown) => Promise<void> | void
}

export type RegisteredPage = {
  readonly id: string
  readonly extensionId: string
  readonly name: string
  readonly routePath: string
  readonly title: string
  readonly description?: string
  readonly order: number
  readonly mount: (container: HTMLElement, context: ExtensionPageContext) => DisposeFn | void
}

export type RegisteredSlot = {
  readonly id: string
  readonly extensionId: string
  readonly name: string
  readonly slot: ExtensionSlotId
  readonly description?: string
  readonly order: number
  readonly mount: (container: HTMLElement, context: ExtensionSlotContext) => DisposeFn | void
  readonly update?: (container: HTMLElement, context: ExtensionSlotContext) => void
}

export type RegisteredSnippetTemplate = {
  readonly id: string
  readonly extensionId: string
  readonly name: string
  readonly label: string
  readonly description?: string
  readonly schema?: unknown
  readonly defaultData: unknown
}

export type RegisteredTheme = {
  readonly id: string
  readonly extensionId: string
  readonly name: string
  readonly label: string
  readonly description?: string
  readonly tokens: ExtensionThemeTokenMap
  readonly darkTokens?: ExtensionThemeTokenMap
}

export type ExtensionPlaybackState = {
  readonly status: 'idle' | 'loading' | 'running' | 'paused' | 'completed' | 'cancelled' | 'failed'
  readonly projectName: string | null
  readonly currentSnippetId?: string | null
}

export type ExtensionProjectSnapshot = {
  readonly name: string
  readonly path: string
  readonly metadata: ProjectMetadata
  readonly assets: ProjectAssets
  readonly modelRegistry: ModelRegistry
}

export type ExtensionEventMap = {
  'project:open': { readonly project: ExtensionProjectSnapshot }
  'project:close': { readonly projectName: string }
  'story:change': { readonly projectName: string; readonly story: IdentifiedStoryData }
  'selection:change': {
    readonly projectName: string | null
    readonly snippetId: string | null
    readonly snippet: IdentifiedSnippetData | null
  }
  'playback:state': ExtensionPlaybackState
  'extensions:change': { readonly extensions: readonly ExtensionRuntimeRecord[] }
  'storage:change': {
    readonly extensionId: string
    readonly projectName: string | null
  }
}

export type ExtensionEventName = keyof ExtensionEventMap

/**
 * Mutable-feeling batch builder passed to `api.editor.batch((draft) => { ... })`.
 * All mutations performed inside `batch` commit as a single undo step.
 */
export type StoryEditBuilder = {
  readonly story: IdentifiedStoryData
  append(snippet: SnippetInput): string
  insertAt(index: number, snippet: SnippetInput): string
  update(
    snippetId: string,
    updater: (current: IdentifiedSnippetData) => IdentifiedSnippetData
  ): boolean
  remove(snippetId: string): boolean
  replaceStory(nextStory: StoryInput | IdentifiedStoryData): void
}

export type ExtensionReadApi = {
  getProject(): ExtensionProjectSnapshot | null
  getStory(): IdentifiedStoryData | null
  getSelection(): {
    readonly snippetId: string | null
    readonly snippet: IdentifiedSnippetData | null
  }
  getPlaybackState(): ExtensionPlaybackState
}

export type ExtensionEditorApi = {
  readonly isAvailable: boolean
  getStory(): IdentifiedStoryData | null
  getSelection(): {
    readonly snippetId: string | null
    readonly snippet: IdentifiedSnippetData | null
  }
  batch(mutate: (draft: StoryEditBuilder) => void): boolean
  appendSnippet(snippet: SnippetInput): string | null
  removeSnippet(snippetId: string): boolean
  selectSnippet(snippetId: string | null): void
}

export type ExtensionRegisterApi = {
  vfx(name: string, definition: ExtensionVfxDefinition): DisposeFn
  snippet(name: string, definition: ExtensionSnippetDefinition): DisposeFn
  command(name: string, definition: ExtensionCommandDefinition): DisposeFn
  page(name: string, definition: ExtensionPageDefinition): DisposeFn
  slot(name: string, definition: ExtensionSlotDefinition): DisposeFn
  css(cssText: string): DisposeFn
  locale(language: string, resources: Readonly<Record<string, unknown>>): DisposeFn
  theme(name: string, definition: ExtensionThemeDefinition): DisposeFn
  settings(definition: ExtensionSettingsDefinition): DisposeFn
}

export type ExtensionEventsApi = {
  on<TEvent extends ExtensionEventName>(
    event: TEvent,
    listener: (payload: ExtensionEventMap[TEvent]) => void
  ): DisposeFn
}

export type ExtensionKeyValueStore = {
  get<TValue = unknown>(key: string): Promise<TValue | undefined>
  set(key: string, value: unknown): Promise<void>
  delete(key: string): Promise<void>
  keys(): Promise<string[]>
  getAll(): Promise<Record<string, unknown>>
}

export type ExtensionStorageApi = {
  readonly extension: ExtensionKeyValueStore
  project(projectName?: string): ExtensionKeyValueStore
}

export type ExtensionSettingsApi = {
  get<TValue = unknown>(key: string): Promise<TValue | undefined>
  set(key: string, value: unknown): Promise<void>
  getAll(): Promise<Record<string, unknown>>
}

export type ExtensionDialogContext = {
  readonly close: () => void
}

export type ExtensionDialogOptions = {
  readonly title: string
  readonly description?: string
  readonly size?: 'sm' | 'md' | 'lg'
  mount(container: HTMLElement, context: ExtensionDialogContext): DisposeFn | void
}

export type ExtensionUiApi = {
  notify(message: string, options?: { variant?: 'info' | 'success' | 'error' }): void
  confirm(options: {
    title: string
    description?: string
    confirmLabel?: string
    cancelLabel?: string
  }): Promise<boolean>
  openDialog(options: ExtensionDialogOptions): { readonly close: () => void }
}

export type ExtensionProjectApi = {
  addRequirement(range?: string): Promise<boolean>
  removeRequirement(): Promise<boolean>
  importAsset(
    kind: Exclude<ProjectAssetKind, 'models'>,
    sourcePath: string
  ): Promise<{ readonly key: string; readonly assets: ProjectAssets }>
  importAssetBytes(
    kind: Exclude<ProjectAssetKind, 'models'>,
    fileName: string,
    bytes: Uint8Array
  ): Promise<{ readonly key: string; readonly assets: ProjectAssets }>
}

export type ExtensionMetaApi = {
  readonly id: string
  readonly version: string
  readonly apiVersion: typeof EXTENSION_API_VERSION
  readonly window: ExtensionWindowTarget
  namespace(localName: string): string
  assetUrl(relativePath: string): string
  getExports<TExports = Record<string, unknown>>(extensionId: string): TExports | undefined
  listExtensions(): readonly ExtensionRuntimeRecord[]
  listCommands(): readonly RegisteredCommand[]
  listSnippetTemplates(): readonly RegisteredSnippetTemplate[]
}

export type ExtensionHttpInit = {
  readonly method?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export type ExtensionHttpResponse = {
  readonly status: number
  readonly ok: boolean
  readonly headers: Readonly<Record<string, string>>
  text(): Promise<string>
  json<T = unknown>(): Promise<T>
}

export type ExtensionHttpStreamHandlers = {
  onHeaders?(info: {
    readonly status: number
    readonly ok: boolean
    readonly headers: Readonly<Record<string, string>>
  }): void
  onChunk(chunk: string): void
}

export type ExtensionNetApi = {
  fetch(url: string, init?: ExtensionHttpInit): Promise<ExtensionHttpResponse>
  fetchStream(
    url: string,
    init: ExtensionHttpInit | undefined,
    handlers: ExtensionHttpStreamHandlers
  ): Promise<void>
}

export type ExtensionApi = {
  readonly meta: ExtensionMetaApi
  readonly register: ExtensionRegisterApi
  readonly read: ExtensionReadApi
  readonly editor: ExtensionEditorApi
  readonly project: ExtensionProjectApi
  readonly events: ExtensionEventsApi
  readonly storage: ExtensionStorageApi
  readonly settings: ExtensionSettingsApi
  readonly ui: ExtensionUiApi
  readonly net: ExtensionNetApi
  readonly pixi: typeof PixiNamespace
  t(key: string, options?: Record<string, unknown>): string
}

export type ExtensionActivateReturn =
  | void
  | DisposeFn
  | {
      readonly exports?: Record<string, unknown>
      readonly dispose?: DisposeFn
    }

export type ExtensionActivateFn = (
  api: ExtensionApi
) => ExtensionActivateReturn | Promise<ExtensionActivateReturn>

export type ExtensionModule = {
  readonly default?: ExtensionActivateFn
  readonly activate?: ExtensionActivateFn
}

export type MissingExtensionRequirement = {
  readonly requirement: ProjectExtensionRequirement
  readonly reason: 'not-installed' | 'disabled' | 'version-mismatch'
  readonly installedVersion?: string
}
