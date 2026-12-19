import { i18n } from '@/i18n'
import {
  formatExtensionSnippetKey,
  registerExtensionSnippetHandler,
  registerExtensionVisualEffect
} from '@/story/extensionHooks'
import type {
  ExtensionApi,
  DisposeFn,
  ExtensionCommandDefinition,
  ExtensionPageDefinition,
  ExtensionSettingsDefinition,
  ExtensionSlotDefinition,
  ExtensionSnippetDefinition,
  ExtensionThemeDefinition,
  ExtensionVfxDefinition,
  RegisteredCommand,
  RegisteredPage,
  RegisteredSlot,
  RegisteredSnippetTemplate,
  RegisteredTheme
} from '../types'
import type { ExtensionApiHostContext } from './context'

export function createRegistrationApi(
  extensionId: string,
  track: (dispose: DisposeFn) => DisposeFn,
  host: ExtensionApiHostContext
): ExtensionApi['register'] {
  return {
    vfx: (name: string, definition: ExtensionVfxDefinition): DisposeFn => {
      const qualified: string = host.qualifyName(extensionId, name)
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
      host.snippetTemplates.set(qualified, template)
      host.invalidateSnapshot()
      return track((): void => {
        disposeHandler()
        if (host.snippetTemplates.get(qualified) === template) {
          host.snippetTemplates.delete(qualified)
          host.invalidateSnapshot()
        }
      })
    },
    command: (name: string, definition: ExtensionCommandDefinition): DisposeFn => {
      const qualified: string = host.qualifyName(extensionId, name)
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
      host.commands.set(qualified, entry)
      host.invalidateSnapshot()
      return track((): void => {
        if (host.commands.get(qualified) === entry) {
          host.commands.delete(qualified)
          host.invalidateSnapshot()
        }
      })
    },
    page: (name: string, definition: ExtensionPageDefinition): DisposeFn => {
      const qualified: string = host.qualifyName(extensionId, name)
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
      host.pages.set(qualified, entry)
      host.invalidateSnapshot()
      return track((): void => {
        if (host.pages.get(qualified) === entry) {
          host.pages.delete(qualified)
          host.invalidateSnapshot()
        }
      })
    },
    slot: (name: string, definition: ExtensionSlotDefinition): DisposeFn => {
      const qualified: string = host.qualifyName(extensionId, name)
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
      host.slots.set(qualified, entry)
      host.invalidateSnapshot()
      return track((): void => {
        if (host.slots.get(qualified) === entry) {
          host.slots.delete(qualified)
          host.invalidateSnapshot()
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
      const qualified: string = host.qualifyName(extensionId, name)
      const entry: RegisteredTheme = {
        id: qualified,
        extensionId,
        name,
        label: definition.label ?? name,
        description: definition.description,
        tokens: definition.tokens,
        darkTokens: definition.darkTokens
      }
      host.themes.set(qualified, entry)
      const styleEl: HTMLStyleElement | null = injectThemeStyle(extensionId, qualified, definition)
      host.invalidateSnapshot()
      return track((): void => {
        styleEl?.remove()
        if (host.themes.get(qualified) === entry) {
          host.themes.delete(qualified)
          host.invalidateSnapshot()
        }
      })
    },
    settings: (definition: ExtensionSettingsDefinition): DisposeFn => {
      host.settingsSchemas.set(extensionId, definition)
      host.invalidateSnapshot()
      return track((): void => {
        if (host.settingsSchemas.get(extensionId) === definition) {
          host.settingsSchemas.delete(extensionId)
          host.invalidateSnapshot()
        }
      })
    }
  }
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
