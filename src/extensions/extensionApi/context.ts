import type { IdentifiedSnippetData, IdentifiedStoryData } from '@/story'
import type { ProjectAssetKind, ProjectAssets } from '@/project/assets'
import type {
  DisposeFn,
  ExtensionDialogOptions,
  ExtensionEventMap,
  ExtensionEventName,
  ExtensionPlaybackState,
  ExtensionProjectSnapshot,
  ExtensionRuntimeRecord,
  ExtensionSettingsDefinition,
  ExtensionWindowTarget,
  RegisteredCommand,
  RegisteredPage,
  RegisteredSlot,
  RegisteredSnippetTemplate,
  RegisteredTheme
} from '../types'

export type ExtensionEditorBridge = {
  getStory(): IdentifiedStoryData | null
  getSelection(): {
    readonly snippetId: string | null
    readonly snippet: IdentifiedSnippetData | null
  }
  getSelectedSnippetIds?(): readonly string[]
  selectSnippets?(snippetIds: readonly string[]): void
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

type ExtensionApiSnapshot = {
  readonly extensions: readonly ExtensionRuntimeRecord[]
  readonly commands: readonly RegisteredCommand[]
  readonly snippetTemplates: readonly RegisteredSnippetTemplate[]
}

export type ExtensionApiHostContext = {
  readonly windowTarget: ExtensionWindowTarget
  readonly commands: Map<string, RegisteredCommand>
  readonly pages: Map<string, RegisteredPage>
  readonly slots: Map<string, RegisteredSlot>
  readonly snippetTemplates: Map<string, RegisteredSnippetTemplate>
  readonly themes: Map<string, RegisteredTheme>
  readonly settingsSchemas: Map<string, ExtensionSettingsDefinition>
  qualifyName(extensionId: string, localName: string): string
  getCurrentProject(): ExtensionProjectSnapshot | null
  getProjectSessionId(): number
  getCurrentPlayback(): ExtensionPlaybackState
  getEditorBridge(): ExtensionEditorBridge | null
  getUiBridge(): ExtensionUiBridge | null
  getExports(extensionId: string): Record<string, unknown> | undefined
  getSnapshot(): ExtensionApiSnapshot
  invalidateSnapshot(): void
  updateCurrentProjectMetadata(
    projectName: string,
    sessionId: number,
    metadata: ExtensionProjectSnapshot['metadata']
  ): void
  updateProjectMetadata(projectName: string, metadata: ExtensionProjectSnapshot['metadata']): void
  emitProjectMetadataChanged(
    projectName: string,
    metadata: ExtensionProjectSnapshot['metadata']
  ): void
  updateProjectAssets(projectName: string, assets: ExtensionProjectSnapshot['assets']): void
  notifyProjectsChanged(): Promise<void>
  openDialog(extensionId: string, options: ExtensionDialogOptions): { readonly close: () => void }
  registerEventListener<TEvent extends ExtensionEventName>(
    extensionId: string,
    event: TEvent,
    listener: (payload: ExtensionEventMap[TEvent]) => void
  ): DisposeFn
}
