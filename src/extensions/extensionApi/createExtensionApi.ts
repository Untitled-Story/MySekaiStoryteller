import type * as PixiNamespace from 'pixi.js'
import { getVersion } from '@tauri-apps/api/app'
import { getRuntimePlatform } from '@/lib/platform'
import { describeError, logger } from '@/lib/logger'
import { localAssetUrl } from '@/lib/projectAssetUrl'
import { i18n } from '@/i18n'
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
  inspectProjectArchive,
  importProjectArchive,
  exportProjectArchive
} from '@/project/archive'
import {
  EXTENSION_API_VERSION,
  type DisposeFn,
  type ExtensionApi,
  type ExtensionEventMap,
  type ExtensionEventName,
  type ExtensionRuntimeRecord,
  type InstalledExtension,
  type RegisteredCommand,
  type RegisteredSnippetTemplate
} from '../types'
import type { ExtensionApiHostContext } from './context'
import { createEditorProjectApi } from './createEditorProjectApi'
import { createNetworkApi } from './createNetworkApi'
import { createRegistrationApi } from './createRegistrationApi'
import { createUiApi } from './createUiApi'

export function trackAsyncDisposer(
  registration: Promise<DisposeFn>,
  track: (dispose: DisposeFn) => DisposeFn
): Promise<DisposeFn> {
  let disposed: boolean = false
  let registeredDispose: DisposeFn | null = null
  const dispose: DisposeFn = track((): void => {
    disposed = true
    registeredDispose?.()
    registeredDispose = null
  })

  return registration.then((unlisten: DisposeFn): DisposeFn => {
    if (disposed) unlisten()
    else registeredDispose = unlisten
    return dispose
  })
}

export function createExtensionApi(
  installed: InstalledExtension,
  disposers: DisposeFn[],
  pixi: typeof PixiNamespace,
  host: ExtensionApiHostContext
): ExtensionApi {
  const extensionId: string = installed.manifest.id
  const track = (dispose: DisposeFn): DisposeFn => {
    let disposed: boolean = false
    const wrapped: DisposeFn = (): void => {
      if (disposed) return
      disposed = true
      try {
        dispose()
      } catch (error: unknown) {
        logger.warn('extensions.dispose_failed', { extensionId, error: describeError(error) })
      }
    }
    disposers.push(wrapped)
    return wrapped
  }

  return {
    meta: {
      id: extensionId,
      version: installed.manifest.version,
      apiVersion: installed.manifest.apiVersion as 1 | typeof EXTENSION_API_VERSION,
      window: host.windowTarget,
      namespace: (localName: string): string => host.qualifyName(extensionId, localName),
      assetUrl: (relativePath: string): string => localAssetUrl(installed.rootPath, relativePath),
      getExports: <TExports = Record<string, unknown>>(depId: string): TExports | undefined =>
        host.getExports(depId) as TExports | undefined,
      listExtensions: (): readonly ExtensionRuntimeRecord[] => host.getSnapshot().extensions,
      listCommands: (): readonly RegisteredCommand[] => host.getSnapshot().commands,
      listSnippetTemplates: (): readonly RegisteredSnippetTemplate[] =>
        host.getSnapshot().snippetTemplates
    },
    register: createRegistrationApi(extensionId, track, host),
    ...createEditorProjectApi(extensionId, installed.manifest.version, host),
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
        return trackAsyncDisposer(onSekaiModelDownloadProgress(handler), track)
      }
    },
    archives: {
      inspect: inspectProjectArchive,
      import: async (path, conflict) => {
        const result = await importProjectArchive(path, conflict)
        await host.notifyProjectsChanged()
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
      ): DisposeFn => track(host.registerEventListener(extensionId, event, listener))
    },
    ...createUiApi(extensionId, track, host),
    net: createNetworkApi(),
    pixi,
    t: (key: string, options?: Record<string, unknown>): string => {
      const ns = `ext.${extensionId}`
      return i18n.t(key, { ns, defaultValue: key, ...options })
    }
  }
}
