import { Assets, Texture } from 'pixi.js'
import { describeError, logger } from '@/lib/logger'
import {
  fetchProjectAssetBlob,
  isMssProtocolUrl,
  type FetchedProjectAssetBlob
} from '@/lib/projectAssetMedia'

const fallbackTextureCache: Map<string, Promise<Texture>> = new Map<string, Promise<Texture>>()

/**
 * Loads a project image into a PixiJS `Texture`.
 *
 * Uses `Assets.load` on the fast path. When that fails on a local `mss://` URL (for example on
 * Windows WebView2 where large custom-protocol responses abort with `TypeError: Failed to fetch`),
 * retries by downloading the file in 8 MiB `Range` chunks and decoding the assembled `Blob`.
 */
export async function loadProjectTexture(url: string): Promise<Texture> {
  const cached: Promise<Texture> | undefined = fallbackTextureCache.get(url)
  if (cached) {
    try {
      const texture: Texture = await cached
      if (!texture.destroyed) {
        return texture
      }
    } catch {
      // Fall through to retry below.
    }
    fallbackTextureCache.delete(url)
  }

  try {
    return await Assets.load<Texture>(url)
  } catch (primaryError: unknown) {
    if (!isMssProtocolUrl(url)) {
      throw primaryError
    }

    logger.warn('asset.texture_range_fallback', {
      url,
      primaryError: describeError(primaryError)
    })

    const loadPromise: Promise<Texture> = loadTextureViaRanges(url)
    fallbackTextureCache.set(url, loadPromise)
    try {
      return await loadPromise
    } catch (fallbackError: unknown) {
      fallbackTextureCache.delete(url)
      logger.error('asset.texture_range_fallback_failed', {
        url,
        error: describeError(fallbackError)
      })
      throw primaryError
    }
  }
}

async function loadTextureViaRanges(url: string): Promise<Texture> {
  const fetched: FetchedProjectAssetBlob = await fetchProjectAssetBlob(url)
  return await decodeBlobToTexture(fetched.blob)
}

async function decodeBlobToTexture(blob: Blob): Promise<Texture> {
  if (typeof createImageBitmap === 'function') {
    const bitmap: ImageBitmap = await createImageBitmap(blob)
    return Texture.from(bitmap)
  }

  const objectUrl: string = URL.createObjectURL(blob)
  try {
    const image: HTMLImageElement = await loadHtmlImage(objectUrl)
    return Texture.from(image)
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
