import { Assets, ImageSource, Texture } from 'pixi.js'
import { describeError, logger } from '@/lib/logger'
import {
  fetchProjectAssetBlob,
  isMssProtocolUrl,
  type FetchedProjectAssetBlob
} from '@/lib/projectAssetMedia'

const DEFAULT_MAX_FALLBACK_CACHE_ENTRIES: number = 8

export type ProjectTextureLike = {
  readonly destroyed: boolean
  readonly source: {
    readonly destroyed: boolean
  }
  destroy(destroySource?: boolean): void
}

export type ProjectTextureLoaderDeps<TTexture extends ProjectTextureLike = Texture> = {
  loadPrimary: (url: string) => Promise<TTexture>
  fetchBlob: (url: string) => Promise<FetchedProjectAssetBlob>
  decodeBlob: (blob: Blob, label: string) => Promise<TTexture>
  maxCacheEntries?: number
  onFallbackWarn?: (url: string, primaryError: unknown) => void
  onFallbackError?: (url: string, fallbackError: unknown) => void
}

export type ProjectTextureLoader<TTexture extends ProjectTextureLike = Texture> = {
  load: (url: string) => Promise<TTexture>
  clearCache: () => void
  readonly cacheSize: () => number
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isTextureAlive(texture: ProjectTextureLike): boolean {
  return !texture.destroyed && !texture.source.destroyed
}

export function createProjectTextureLoader<TTexture extends ProjectTextureLike = Texture>(
  deps: ProjectTextureLoaderDeps<TTexture>
): ProjectTextureLoader<TTexture> {
  const maxCacheEntries: number = Math.max(
    1,
    deps.maxCacheEntries ?? DEFAULT_MAX_FALLBACK_CACHE_ENTRIES
  )
  const fallbackCache: Map<string, Promise<TTexture>> = new Map<string, Promise<TTexture>>()

  function touchCacheEntry(url: string, promise: Promise<TTexture>): void {
    fallbackCache.delete(url)
    fallbackCache.set(url, promise)
  }

  function evictOldestIfNeeded(): void {
    while (fallbackCache.size > maxCacheEntries) {
      const oldestKey: string | undefined = fallbackCache.keys().next().value
      if (oldestKey === undefined) break
      const evictedPromise: Promise<TTexture> | undefined = fallbackCache.get(oldestKey)
      fallbackCache.delete(oldestKey)
      if (evictedPromise) {
        void evictedPromise
          .then((texture: TTexture): void => {
            if (isTextureAlive(texture)) {
              texture.destroy(true)
            }
          })
          .catch((): void => undefined)
      }
    }
  }

  async function tryGetCachedTexture(url: string): Promise<TTexture | null> {
    const cached: Promise<TTexture> | undefined = fallbackCache.get(url)
    if (!cached) return null

    try {
      const texture: TTexture = await cached
      if (isTextureAlive(texture)) {
        // Refresh LRU position if this entry is still the active one for `url`.
        if (fallbackCache.get(url) === cached) {
          touchCacheEntry(url, cached)
        }
        return texture
      }
    } catch {
      // Fall through to remove stale rejected entry.
    }

    if (fallbackCache.get(url) === cached) {
      fallbackCache.delete(url)
    }
    return null
  }

  async function load(url: string): Promise<TTexture> {
    const existing: TTexture | null = await tryGetCachedTexture(url)
    if (existing) {
      return existing
    }

    try {
      return await deps.loadPrimary(url)
    } catch (primaryError: unknown) {
      if (!isMssProtocolUrl(url)) {
        throw primaryError
      }

      // Deduplicate concurrent fallback loads for the same URL.
      const concurrent: Promise<TTexture> | undefined = fallbackCache.get(url)
      if (concurrent) {
        const reused: TTexture | null = await tryGetCachedTexture(url)
        if (reused) {
          return reused
        }
      }

      deps.onFallbackWarn?.(url, primaryError)

      const loadPromise: Promise<TTexture> = (async (): Promise<TTexture> => {
        const fetched: FetchedProjectAssetBlob = await deps.fetchBlob(url)
        return await deps.decodeBlob(fetched.blob, url)
      })()

      fallbackCache.set(url, loadPromise)
      evictOldestIfNeeded()

      try {
        return await loadPromise
      } catch (fallbackError: unknown) {
        if (fallbackCache.get(url) === loadPromise) {
          fallbackCache.delete(url)
        }
        deps.onFallbackError?.(url, fallbackError)
        throw new Error(
          `Failed to load project image ${url}: ${formatErrorMessage(primaryError)} (range fallback: ${formatErrorMessage(fallbackError)})`
        )
      }
    }
  }

  function clearCache(): void {
    const entries: Promise<TTexture>[] = [...fallbackCache.values()]
    fallbackCache.clear()
    for (const entry of entries) {
      void entry
        .then((texture: TTexture): void => {
          if (isTextureAlive(texture)) {
            texture.destroy(true)
          }
        })
        .catch((): void => undefined)
    }
  }

  return {
    load,
    clearCache,
    cacheSize: (): number => fallbackCache.size
  }
}

async function decodeBlobToTexture(blob: Blob, label: string): Promise<Texture> {
  if (typeof createImageBitmap === 'function') {
    const bitmap: ImageBitmap = await createImageBitmap(blob)
    try {
      const source: ImageSource = new ImageSource({
        resource: bitmap,
        alphaMode: 'premultiply-alpha-on-upload',
        label
      })
      source.once('destroy', (): void => {
        bitmap.close()
      })
      return new Texture({ source, label })
    } catch (error: unknown) {
      bitmap.close()
      throw error
    }
  }

  const objectUrl: string = URL.createObjectURL(blob)
  try {
    const image: HTMLImageElement = await loadHtmlImage(objectUrl)
    if (typeof image.decode === 'function') {
      await image.decode().catch((): void => undefined)
    }
    const source: ImageSource = new ImageSource({
      resource: image,
      alphaMode: 'premultiply-alpha-on-upload',
      label
    })
    return new Texture({ source, label })
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise<HTMLImageElement>(
    (resolve: (value: HTMLImageElement) => void, reject: (reason?: unknown) => void): void => {
      const image: HTMLImageElement = new Image()
      image.onload = (): void => resolve(image)
      image.onerror = (): void => reject(new Error('Failed to decode image blob'))
      image.src = src
    }
  )
}

const defaultLoader: ProjectTextureLoader<Texture> = createProjectTextureLoader<Texture>({
  loadPrimary: (url: string): Promise<Texture> => Assets.load<Texture>(url),
  fetchBlob: (url: string): Promise<FetchedProjectAssetBlob> => fetchProjectAssetBlob(url),
  decodeBlob: decodeBlobToTexture,
  onFallbackWarn: (url: string, primaryError: unknown): void => {
    logger.warn('asset.texture_range_fallback', {
      url,
      primaryError: describeError(primaryError)
    })
  },
  onFallbackError: (url: string, fallbackError: unknown): void => {
    logger.error('asset.texture_range_fallback_failed', {
      url,
      error: describeError(fallbackError)
    })
  }
})

/**
 * Loads a project image into a PixiJS `Texture`.
 *
 * Uses `Assets.load` on the fast path. When that fails on a local `mss://` URL (for example on
 * Windows WebView2 where large custom-protocol responses abort with `TypeError: Failed to fetch`),
 * retries by downloading the file in 8 MiB `Range` chunks and decoding the assembled `Blob`.
 */
export function loadProjectTexture(url: string): Promise<Texture> {
  return defaultLoader.load(url)
}
