import type { ExtensionSnippetData } from './schema'
import type { StorySceneState, StorySnippetReduceContext } from './state'
import type { SnippetContext } from './types'
import type { StoryVisualEffectRegistration } from './vfx/types'

export type ExtensionSnippetInspectorContext = {
  readonly snippet: ExtensionSnippetData
  updateData(nextData: unknown): void
}

export type ExtensionSnippetHandler = {
  readonly qualifiedName: string
  readonly extensionId: string
  readonly name: string
  readonly label?: string
  readonly description?: string
  readonly schema?: unknown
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
  ): (() => void) | void
}

export type ExtensionVisualEffectEntry = StoryVisualEffectRegistration & {
  readonly extensionId: string
  readonly description?: string
  readonly schema?: unknown
}

type ChangeListener = () => void

const snippetHandlers = new Map<string, ExtensionSnippetHandler>()
const visualEffectEntries = new Map<string, ExtensionVisualEffectEntry>()
const listeners = new Set<ChangeListener>()
let snippetHookVersion: number = 0

function notifyListeners(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Listener errors are isolated from registry mutations.
    }
  }
}

export function formatExtensionSnippetKey(extensionId: string, name: string): string {
  return `ext.${extensionId}/${name}`
}

export function getExtensionSnippetHookVersion(): number {
  return snippetHookVersion
}

export function registerExtensionSnippetHandler(handler: ExtensionSnippetHandler): () => void {
  snippetHandlers.set(handler.qualifiedName, handler)
  snippetHookVersion += 1
  notifyListeners()
  return (): void => {
    if (snippetHandlers.get(handler.qualifiedName) === handler) {
      snippetHandlers.delete(handler.qualifiedName)
      snippetHookVersion += 1
      notifyListeners()
    }
  }
}

export function getExtensionSnippetHandler(
  extensionId: string,
  name: string
): ExtensionSnippetHandler | undefined {
  return snippetHandlers.get(formatExtensionSnippetKey(extensionId, name))
}

export function listExtensionSnippetHandlers(): ExtensionSnippetHandler[] {
  return [...snippetHandlers.values()]
}

export function registerExtensionVisualEffect(entry: ExtensionVisualEffectEntry): () => void {
  visualEffectEntries.set(entry.name, entry)
  notifyListeners()
  return (): void => {
    if (visualEffectEntries.get(entry.name) === entry) {
      visualEffectEntries.delete(entry.name)
      notifyListeners()
    }
  }
}

export function listExtensionVisualEffects(): ExtensionVisualEffectEntry[] {
  return [...visualEffectEntries.values()]
}

export function subscribeStoryExtensionHooks(listener: ChangeListener): () => void {
  listeners.add(listener)
  return (): void => {
    listeners.delete(listener)
  }
}
