import {
  createProject,
  deleteProject,
  deleteProjectAsset,
  getProjectAssetReferences,
  getProjectAssets,
  getProjectMetadata,
  getProjects,
  importProjectAsset,
  patchProjectMetadata,
  registerProjectModel,
  renameProject,
  renameProjectAsset,
  setProjectAssets,
  setProjectMetadata
} from '@/project/api'
import { importProjectAssetBytes } from '../api'
import { getProjectStory, setProjectStory } from '@/story/api'
import { normalizeStoryIds } from '@/story/document'
import { createStoryEditBuilder, storyUsesExtension } from './storyEditing'
import { describeError, logger } from '@/lib/logger'
import type { ProjectAssetKind, ProjectAssets } from '@/project/assets'
import type { ProjectExtensionRequirement, ProjectMetadata } from '@/project/metadata'
import type { ProjectMetadataPatch } from '@/project/api'
import type { IdentifiedSnippetData, IdentifiedStoryData, SnippetInput } from '@/story'
import type {
  ExtensionApi,
  ExtensionPlaybackState,
  ExtensionProjectSnapshot,
  StoryEditBuilder
} from '../types'
import type { ExtensionEditorBridge } from './context'
import type { ExtensionApiHostContext } from './context'

export function createEditorProjectApi(
  extensionId: string,
  extensionVersion: string,
  host: ExtensionApiHostContext
): Pick<ExtensionApi, 'read' | 'editor' | 'project' | 'projects'> {
  const addProjectRequirement = async (range?: string): Promise<boolean> => {
    const project: ExtensionProjectSnapshot | null = host.getCurrentProject()
    if (!project) return false
    const session: number = host.getProjectSessionId()
    const targetRange: string = range?.trim() || `^${extensionVersion}`
    const existing: readonly ProjectExtensionRequirement[] = project.metadata.requires ?? []
    if (
      existing.some(
        (item: ProjectExtensionRequirement): boolean =>
          item.id === extensionId && item.range === targetRange
      )
    )
      return false
    const nextRequires: ProjectExtensionRequirement[] = [
      ...existing.filter((item: ProjectExtensionRequirement): boolean => item.id !== extensionId),
      { id: extensionId, range: targetRange }
    ]
    const nextMetadata: ProjectMetadata = { ...project.metadata, requires: nextRequires }
    await setProjectMetadata(project.name, nextMetadata)
    if (host.getProjectSessionId() === session && host.getCurrentProject()?.name === project.name)
      host.updateCurrentProjectMetadata(project.name, session, nextMetadata)
    return true
  }
  const syncRequiresIfUsed = (story: IdentifiedStoryData): void => {
    if (storyUsesExtension(story.snippets, extensionId))
      void addProjectRequirement().catch((error: unknown): void =>
        logger.warn('extensions.auto_require_failed', { extensionId, error: describeError(error) })
      )
  }
  return {
    read: {
      getProject: (): ExtensionProjectSnapshot | null => host.getCurrentProject(),
      getStory: (): IdentifiedStoryData | null => {
        const story: IdentifiedStoryData | null = host.getEditorBridge()?.getStory() ?? null
        return story ? structuredClone(story) : null
      },
      getSelection: (): {
        readonly snippetId: string | null
        readonly snippet: IdentifiedSnippetData | null
        readonly snippetIds: readonly string[]
      } => {
        const sel = host.getEditorBridge()?.getSelection() ?? { snippetId: null, snippet: null }
        return {
          snippetId: sel.snippetId,
          snippet: sel.snippet ? structuredClone(sel.snippet) : null,
          snippetIds:
            host.getEditorBridge()?.getSelectedSnippetIds?.() ??
            (sel.snippetId ? [sel.snippetId] : [])
        }
      },
      getPlaybackState: (): ExtensionPlaybackState => host.getCurrentPlayback()
    },
    editor: {
      get isAvailable(): boolean {
        return (host.getEditorBridge()?.getStory() ?? null) !== null
      },
      getStory: (): IdentifiedStoryData | null => {
        const story: IdentifiedStoryData | null = host.getEditorBridge()?.getStory() ?? null
        return story ? structuredClone(story) : null
      },
      getSelection: (): {
        readonly snippetId: string | null
        readonly snippet: IdentifiedSnippetData | null
        readonly snippetIds: readonly string[]
      } => {
        const sel = host.getEditorBridge()?.getSelection() ?? { snippetId: null, snippet: null }
        return {
          snippetId: sel.snippetId,
          snippet: sel.snippet ? structuredClone(sel.snippet) : null,
          snippetIds:
            host.getEditorBridge()?.getSelectedSnippetIds?.() ??
            (sel.snippetId ? [sel.snippetId] : [])
        }
      },
      batch: (mutate: (draft: StoryEditBuilder) => void): boolean => {
        const bridge: ExtensionEditorBridge | null = host.getEditorBridge()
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
        const bridge: ExtensionEditorBridge | null = host.getEditorBridge()
        const current: IdentifiedStoryData | null = bridge?.getStory() ?? null
        if (!bridge || !current) return null
        const builder = createStoryEditBuilder(current)
        const insertedId: string = builder.append(snippet)
        bridge.commitStory(builder.story)
        syncRequiresIfUsed(builder.story)
        return insertedId
      },
      removeSnippet: (snippetId: string): boolean => {
        const bridge: ExtensionEditorBridge | null = host.getEditorBridge()
        const current: IdentifiedStoryData | null = bridge?.getStory() ?? null
        if (!bridge || !current) return false
        const builder = createStoryEditBuilder(current)
        const removed: boolean = builder.remove(snippetId)
        if (removed) bridge.commitStory(builder.story)
        return removed
      },
      selectSnippet: (snippetId: string | null): void => {
        host.getEditorBridge()?.selectSnippet(snippetId)
      },
      selectSnippets: (snippetIds: readonly string[]): void => {
        host.getEditorBridge()?.selectSnippets?.(snippetIds)
      },
      getSelectedSnippetIds: (): readonly string[] => {
        const selection = host.getEditorBridge()?.getSelection() ?? {
          snippetId: null,
          snippet: null
        }
        return (
          host.getEditorBridge()?.getSelectedSnippetIds?.() ??
          (selection.snippetId ? [selection.snippetId] : [])
        )
      },
      playbackCommand: (command: 'play' | 'pause' | 'stop' | 'seek', snippetId?: string): void => {
        host.getEditorBridge()?.playbackCommand?.(command, snippetId)
      }
    },
    project: {
      addRequirement: addProjectRequirement,
      removeRequirement: async (): Promise<boolean> => {
        const project: ExtensionProjectSnapshot | null = host.getCurrentProject()
        if (!project) return false
        const session: number = host.getProjectSessionId()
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
        if (
          host.getProjectSessionId() === session &&
          host.getCurrentProject()?.name === project.name
        ) {
          host.updateCurrentProjectMetadata(project.name, session, nextMetadata)
        }
        return true
      },
      importAsset: async (
        kind: Exclude<ProjectAssetKind, 'models'>,
        sourcePath: string
      ): Promise<{ readonly key: string; readonly assets: ProjectAssets }> => {
        const project: ExtensionProjectSnapshot | null = host.getCurrentProject()
        if (!project) throw new Error('No active project available')
        const session: number = host.getProjectSessionId()
        const result = await runEditorProjectMutation(
          host,
          (): Promise<{ readonly key: string; readonly assets: ProjectAssets }> =>
            importProjectAsset(project.name, kind, sourcePath)
        )
        if (
          host.getProjectSessionId() === session &&
          host.getCurrentProject()?.name === project.name
        ) {
          host.updateProjectAssets(project.name, result.assets)
        }
        return { key: result.key, assets: result.assets }
      },
      importAssetBytes: async (
        kind: Exclude<ProjectAssetKind, 'models'>,
        fileName: string,
        bytes: Uint8Array
      ): Promise<{ readonly key: string; readonly assets: ProjectAssets }> => {
        const project: ExtensionProjectSnapshot | null = host.getCurrentProject()
        if (!project) throw new Error('No active project available')
        const session: number = host.getProjectSessionId()
        const result = await runEditorProjectMutation(
          host,
          (): Promise<{ readonly key: string; readonly assets: ProjectAssets }> =>
            importProjectAssetBytes(project.name, kind, fileName, bytes)
        )
        if (
          host.getProjectSessionId() === session &&
          host.getCurrentProject()?.name === project.name
        ) {
          host.updateProjectAssets(project.name, result.assets)
        }
        return result
      },
      renameAsset: async (kind, oldKey, newKey): Promise<ProjectAssets> => {
        const project = requireCurrentProject(host.getCurrentProject())
        const bridge = host.getEditorBridge()
        const assets = await runEditorProjectMutation(
          host,
          (): Promise<ProjectAssets> =>
            bridge?.renameAsset
              ? bridge.renameAsset(project.name, kind, oldKey, newKey)
              : renameProjectAsset(project.name, kind, oldKey, newKey)
        )
        host.updateProjectAssets(project.name, assets)
        return assets
      },
      deleteAsset: async (kind, key): Promise<ProjectAssets> => {
        const project = requireCurrentProject(host.getCurrentProject())
        const assets = await runEditorProjectMutation(
          host,
          (): Promise<ProjectAssets> => deleteProjectAsset(project.name, kind, key)
        )
        host.updateProjectAssets(project.name, assets)
        return assets
      },
      getAssetReferences: async (kind, key) => {
        const project = requireCurrentProject(host.getCurrentProject())
        return getProjectAssetReferences(project.name, kind, key)
      },
      registerModel: async (modelId, key, name): Promise<ProjectAssets> => {
        const project = requireCurrentProject(host.getCurrentProject())
        const result = await runEditorProjectMutation(host, () =>
          registerProjectModel(project.name, modelId, key, name)
        )
        host.updateProjectAssets(project.name, result.assets)
        return result.assets
      },
      getStory: async (): Promise<IdentifiedStoryData> => {
        const project = requireCurrentProject(host.getCurrentProject())
        return normalizeStoryIds(await getProjectStory(project.name))
      },
      setStory: async (story): Promise<void> => {
        const project = requireCurrentProject(host.getCurrentProject())
        const session: number = host.getProjectSessionId()
        await runEditorProjectMutation(host, async (): Promise<void> => {
          await setProjectStory(project.name, story)
          if (
            host.getProjectSessionId() === session &&
            host.getCurrentProject()?.name === project.name
          ) {
            host.getEditorBridge()?.commitStory(normalizeStoryIds(story))
          }
        })
      },
      getAssets: async (): Promise<ProjectAssets> => {
        const project = requireCurrentProject(host.getCurrentProject())
        return getProjectAssets(project.name)
      },
      setAssets: async (assets): Promise<void> => {
        const project = requireCurrentProject(host.getCurrentProject())
        await runEditorProjectMutation(
          host,
          (): Promise<void> => setProjectAssets(project.name, assets)
        )
        host.updateProjectAssets(project.name, assets)
      }
    },
    projects: {
      list: async (): Promise<readonly string[]> => getProjects(),
      create: async (name): Promise<void> => {
        await createProject(name)
        await host.notifyProjectsChanged()
      },
      rename: async (name, nextName): Promise<void> => {
        await renameProject(name, nextName)
        await host.notifyProjectsChanged()
      },
      delete: async (name): Promise<void> => {
        await deleteProject(name)
        await host.notifyProjectsChanged()
      },
      getMetadata: (name): Promise<ProjectMetadata | null> => getProjectMetadata(name),
      updateMetadata: async (name, patch: ProjectMetadataPatch): Promise<ProjectMetadata> => {
        const metadata: ProjectMetadata = await patchProjectMetadata(name, patch)
        if (host.getCurrentProject()?.name === name) {
          host.updateProjectMetadata(name, metadata)
        }
        host.emitProjectMetadataChanged(name, metadata)
        return metadata
      },
      setPinned: async (name, pinned): Promise<void> => {
        const metadata: ProjectMetadata = await patchProjectMetadata(name, { pinned })
        if (host.getCurrentProject()?.name === name) {
          host.updateProjectMetadata(name, metadata)
        }
        host.emitProjectMetadataChanged(name, metadata)
      }
    }
  }
}

async function runEditorProjectMutation<TResult>(
  host: ExtensionApiHostContext,
  mutation: () => Promise<TResult>
): Promise<TResult> {
  const bridge = host.getEditorBridge()
  if (!bridge) return mutation()
  if (bridge.flushWrites && !(await bridge.flushWrites())) {
    throw new Error('Cannot modify the project while editor changes are unsaved')
  }
  return bridge.runProjectMutation ? bridge.runProjectMutation(mutation) : mutation()
}

function requireCurrentProject(project: ExtensionProjectSnapshot | null): ExtensionProjectSnapshot {
  if (!project) throw new Error('No active project available')
  return project
}
