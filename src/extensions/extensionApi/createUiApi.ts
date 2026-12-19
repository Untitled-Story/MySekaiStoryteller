import { logger } from '@/lib/logger'
import { getExtensionStorage, patchExtensionStorage } from '../api'
import type {
  ExtensionApi,
  DisposeFn,
  ExtensionDialogOptions,
  ExtensionKeyValueStore,
  ExtensionPickedFile,
  ExtensionSettingField
} from '../types'
import type { ExtensionApiHostContext } from './context'

const SETTINGS_STORAGE_PREFIX = '__ext_setting__:'

export function createUiApi(
  extensionId: string,
  track: (dispose: DisposeFn) => DisposeFn,
  host: ExtensionApiHostContext
): Pick<ExtensionApi, 'storage' | 'settings' | 'ui'> {
  const extensionStore: ExtensionKeyValueStore = createStorageStore(extensionId)
  return {
    storage: {
      extension: extensionStore,
      project: (projectName?: string): ExtensionKeyValueStore => {
        const resolvedName: string | undefined = projectName ?? host.getCurrentProject()?.name
        if (!resolvedName) {
          throw new Error('No active project available for project-scoped extension storage')
        }
        return createStorageStore(extensionId, resolvedName)
      }
    },
    settings: {
      get: async <TValue = unknown>(key: string): Promise<TValue | undefined> => {
        const stored = await extensionStore.get<unknown>(`${SETTINGS_STORAGE_PREFIX}${key}`)
        const field: ExtensionSettingField | undefined = host.settingsSchemas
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
        const schema = host.settingsSchemas.get(extensionId)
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
        const bridge = host.getUiBridge()
        if (bridge) {
          bridge.notify(message, variant)
        } else {
          logger.info('extensions.notify', { extensionId, variant, message })
        }
      },
      confirm: async (options): Promise<boolean> => {
        const bridge = host.getUiBridge()
        if (bridge) {
          return bridge.confirm(options)
        }
        return typeof window !== 'undefined' ? window.confirm(options.title) : false
      },
      openDialog: (options: ExtensionDialogOptions): { readonly close: () => void } => {
        const dialog = host.openDialog(extensionId, options)
        track(dialog.close)
        return dialog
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
