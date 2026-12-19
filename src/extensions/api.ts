import { invoke } from '@tauri-apps/api/core'
import { runLoggedOperation } from '@/lib/logger'
import type { ProjectAssetKind, ProjectAssets } from '@/project/assets'
import type { InspectedExtensionPackage, InstalledExtension } from './types'

export const EXTENSIONS_CHANGED_EVENT = 'extensions-changed'
export const EXTENSION_STORAGE_CHANGED_EVENT = 'extension-storage-changed'
export const EXTENSION_HTTP_STREAM_EVENT = 'extension-http-stream'

export async function inspectExtensionPackage(
  sourcePath: string
): Promise<InspectedExtensionPackage> {
  return invoke<InspectedExtensionPackage>('inspect_extension_package', { sourcePath })
}

export async function inspectExtensionDirectory(
  folderPath: string
): Promise<InspectedExtensionPackage> {
  return invoke<InspectedExtensionPackage>('inspect_extension_directory', { folderPath })
}

export async function installExtensionPackage(
  sourcePath: string,
  expectedSha256?: string
): Promise<InstalledExtension> {
  return runLoggedOperation(
    'extension.install_package',
    { hasExpectedSha256: Boolean(expectedSha256) },
    (): Promise<InstalledExtension> =>
      invoke<InstalledExtension>('install_extension_package', {
        sourcePath,
        expectedSha256: expectedSha256 ?? null
      })
  )
}

export async function installDevExtension(folderPath: string): Promise<InstalledExtension> {
  return runLoggedOperation(
    'extension.install_dev',
    {},
    (): Promise<InstalledExtension> =>
      invoke<InstalledExtension>('install_dev_extension', { folderPath })
  )
}

export async function reloadExtensions(): Promise<void> {
  await invoke<void>('reload_extensions')
}

export async function listExtensions(): Promise<InstalledExtension[]> {
  return invoke<InstalledExtension[]>('list_extensions')
}

export async function setExtensionEnabled(
  extensionId: string,
  enabled: boolean
): Promise<InstalledExtension | null> {
  return invoke<InstalledExtension | null>('set_extension_enabled', { extensionId, enabled })
}

export async function uninstallExtension(extensionId: string): Promise<void> {
  await runLoggedOperation(
    'extension.uninstall',
    { extensionId },
    (): Promise<void> => invoke<void>('uninstall_extension', { extensionId })
  )
}

export async function getExtensionStorage(
  extensionId: string,
  projectName?: string
): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>('get_extension_storage', {
    extensionId,
    projectName: projectName ?? null
  })
}

export async function setExtensionStorage(
  extensionId: string,
  data: Record<string, unknown>,
  projectName?: string
): Promise<void> {
  await invoke<void>('set_extension_storage', {
    extensionId,
    data,
    projectName: projectName ?? null
  })
}

export async function patchExtensionStorage(
  extensionId: string,
  updates: Record<string, unknown>,
  deletes: readonly string[] = [],
  projectName?: string
): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>('patch_extension_storage', {
    extensionId,
    updates,
    deletes: [...deletes],
    projectName: projectName ?? null
  })
}

export type RawExtensionHttpResponse = {
  readonly status: number
  readonly ok: boolean
  readonly headers: Record<string, string>
  readonly body: string
  readonly bodyBase64?: string
}

export async function extensionHttpFetch(request: {
  url: string
  method?: string
  headers?: Readonly<Record<string, string>>
  body?: string
  bodyBase64?: string
  responseType?: 'text' | 'bytes'
  timeoutMs?: number
  requestId?: string
}): Promise<RawExtensionHttpResponse> {
  return invoke<RawExtensionHttpResponse>('extension_http_fetch', { request })
}

export async function abortExtensionHttpRequest(requestId: string): Promise<void> {
  await invoke<void>('abort_extension_http_request', { requestId })
}

export type ExtensionHttpStreamPayload = {
  readonly streamId: string
  readonly kind: 'headers' | 'chunk' | 'done' | 'error'
  readonly status?: number
  readonly ok?: boolean
  readonly headers?: Record<string, string>
  readonly chunk?: string
  readonly chunkBase64?: string
  readonly error?: string
}

export async function extensionHttpFetchStream(
  streamId: string,
  request: {
    url: string
    method?: string
    headers?: Readonly<Record<string, string>>
    body?: string
    bodyBase64?: string
    responseType?: 'text' | 'bytes'
    timeoutMs?: number
  }
): Promise<void> {
  await invoke<void>('extension_http_fetch_stream', { streamId, request })
}

export async function importProjectAssetBytes(
  projectName: string,
  assetKind: Exclude<ProjectAssetKind, 'models'>,
  fileName: string,
  bytes: Uint8Array
): Promise<{ readonly key: string; readonly assets: ProjectAssets }> {
  return invoke<{ readonly key: string; readonly assets: ProjectAssets }>(
    'import_project_asset_bytes',
    {
      projectName,
      assetKind,
      fileName,
      bytes: Array.from(bytes)
    }
  )
}
