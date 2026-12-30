import { ALL_FORMATS, BlobSource, CanvasSink, Input, UrlSource } from 'mediabunny'
import type { InputVideoTrack, Source, WrappedCanvas } from 'mediabunny'
import { CanvasSource, Texture } from 'pixi.js'
import { describeError, logger } from '@/lib/logger'
import {
  fetchProjectAssetBlob,
  isMssProtocolUrl,
  type FetchedProjectAssetBlob
} from '@/lib/projectAssetMedia'
import { StoryAbortError, type OfflineVideoFrameReader } from '@/story'
import {
  VIDEO_LOAD_TIMEOUT_MS,
  cleanupHtmlVideo,
  loadHtmlVideoWithFallback
} from '@/story/backgroundMedia'

const VIDEO_SEEK_EPSILON_SEC: number = 0.004
const FRAME_TIMESTAMP_EPSILON_SEC: number = 1e-4

export async function createOfflineVideoFrameReader(
  url: string,
  signal: AbortSignal
): Promise<OfflineVideoFrameReader> {
  throwIfExportAborted(signal)
  try {
    return await createMediabunnyFrameReader(url, signal)
  } catch (error: unknown) {
    if (signal.aborted) {
      throw error
    }
    logger.warn('export.video_background_mediabunny_fallback', {
      url,
      error: describeError(error)
    })
    return await createHtmlVideoSeekFrameReader(url, signal)
  }
}

async function openMediabunnyInputWithSource(source: Source, signal: AbortSignal): Promise<Input> {
  throwIfExportAborted(signal)
  const input: Input = new Input({
    formats: ALL_FORMATS,
    source
  })
  const handleAbort = (): void => {
    input.dispose()
  }
  signal.addEventListener('abort', handleAbort, { once: true })
  try {
    const track: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!track) {
      input.dispose()
      throw new Error('Video file has no video track')
    }
    throwIfExportAborted(signal)
    return input
  } catch (error: unknown) {
    input.dispose()
    throw error
  } finally {
    signal.removeEventListener('abort', handleAbort)
  }
}

async function openMediabunnyInput(url: string, signal: AbortSignal): Promise<Input> {
  throwIfExportAborted(signal)
  try {
    // Disable UrlSource's unbounded retry loop so failed mss:// reads promptly fall back to BlobSource.
    return await openMediabunnyInputWithSource(
      new UrlSource(url, { getRetryDelay: (): null => null }),
      signal
    )
  } catch (primaryError: unknown) {
    if (signal.aborted || !isMssProtocolUrl(url)) {
      throw primaryError
    }
    const fetched: FetchedProjectAssetBlob = await fetchProjectAssetBlob(url, { signal })
    throwIfExportAborted(signal)
    return await openMediabunnyInputWithSource(new BlobSource(fetched.blob), signal)
  }
}

async function createMediabunnyFrameReader(
  url: string,
  signal: AbortSignal
): Promise<OfflineVideoFrameReader> {
  const input: Input = await openMediabunnyInput(url, signal)
  const handleSetupAbort = (): void => {
    input.dispose()
  }
  signal.addEventListener('abort', handleSetupAbort, { once: true })
  try {
    const videoTrack: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!videoTrack) {
      throw new Error('Video file has no video track')
    }
    const decodable: boolean = await videoTrack.canDecode()
    if (!decodable) {
      throw new Error('Video codec is not decodable via WebCodecs')
    }
    throwIfExportAborted(signal)

    const firstTimestamp: number = await videoTrack.getFirstTimestamp()
    const totalDuration: number = await videoTrack.computeDuration()
    const loopDuration: number = Math.max(0, totalDuration - firstTimestamp)
    const width: number = Math.max(1, videoTrack.displayWidth)
    const height: number = Math.max(1, videoTrack.displayHeight)
    throwIfExportAborted(signal)

    const outputCanvas: HTMLCanvasElement = document.createElement('canvas')
    outputCanvas.width = width
    outputCanvas.height = height
    const ctx: CanvasRenderingContext2D | null = outputCanvas.getContext('2d')
    if (!ctx) {
      throw new Error('Failed to create 2D canvas context for offline video background')
    }

    const source: CanvasSource = new CanvasSource({
      resource: outputCanvas,
      label: url
    })
    const texture: Texture = new Texture({ source, label: url })
    const sink: CanvasSink = new CanvasSink(videoTrack, { poolSize: 4, alpha: true })

    let iterator: AsyncGenerator<WrappedCanvas, void, unknown> | null = null
    let currentFrame: WrappedCanvas | null = null
    let peekFrame: WrappedCanvas | null = null
    let lastDrawnTimestamp: number | null = null
    let readerDestroyed: boolean = false

    const closeIterator = async (
      target: AsyncGenerator<WrappedCanvas, void, unknown> | null = iterator
    ): Promise<void> => {
      if (target === iterator) {
        iterator = null
        currentFrame = null
        peekFrame = null
      }
      if (target) {
        try {
          await target.return()
        } catch {
          // Ignore teardown errors from an already-closed generator.
        }
      }
    }

    const openIteratorFromStart = async (): Promise<void> => {
      await closeIterator()
      if (readerDestroyed) return

      const nextIterator: AsyncGenerator<WrappedCanvas, void, unknown> =
        sink.canvases(firstTimestamp)
      iterator = nextIterator
      const firstResult: IteratorResult<WrappedCanvas, void> = await nextIterator.next()
      if (readerDestroyed || iterator !== nextIterator) {
        await closeIterator(nextIterator)
        return
      }
      if (!firstResult.done) {
        currentFrame = firstResult.value
        const secondResult: IteratorResult<WrappedCanvas, void> = await nextIterator.next()
        if (readerDestroyed || iterator !== nextIterator) {
          await closeIterator(nextIterator)
          return
        }
        peekFrame = secondResult.done ? null : secondResult.value
      }
    }

    const drawFrame = (frame: WrappedCanvas): void => {
      if (readerDestroyed || source.destroyed) return
      if (lastDrawnTimestamp === frame.timestamp) return
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(frame.canvas, 0, 0, width, height)
      source.update()
      lastDrawnTimestamp = frame.timestamp
    }

    return {
      texture,
      async renderAt(elapsedSec: number, renderSignal?: AbortSignal): Promise<void> {
        if (readerDestroyed) return
        throwIfExportAborted(renderSignal)
        const targetSec: number =
          loopDuration > 0
            ? firstTimestamp + (((elapsedSec % loopDuration) + loopDuration) % loopDuration)
            : firstTimestamp

        if (
          !iterator ||
          !currentFrame ||
          targetSec + FRAME_TIMESTAMP_EPSILON_SEC < currentFrame.timestamp
        ) {
          await awaitWithAbort(openIteratorFromStart(), renderSignal)
        }
        if (readerDestroyed) return
        throwIfExportAborted(renderSignal)

        while (
          !readerDestroyed &&
          iterator &&
          peekFrame &&
          peekFrame.timestamp <= targetSec + FRAME_TIMESTAMP_EPSILON_SEC
        ) {
          const activeIterator: AsyncGenerator<WrappedCanvas, void, unknown> = iterator
          currentFrame = peekFrame
          const nextResult: IteratorResult<WrappedCanvas, void> = await awaitWithAbort(
            activeIterator.next(),
            renderSignal
          )
          if (readerDestroyed || iterator !== activeIterator) {
            return
          }
          peekFrame = nextResult.done ? null : nextResult.value
        }

        if (!readerDestroyed && currentFrame) {
          drawFrame(currentFrame)
        }
      },
      async destroy(): Promise<void> {
        if (readerDestroyed) return
        readerDestroyed = true
        // Dispose the Input first so active Mediabunny reads/decoders abort and unblock iterator.return().
        input.dispose()
        try {
          await closeIterator()
        } finally {
          if (!texture.destroyed) {
            texture.destroy(true)
          }
        }
      }
    }
  } catch (error: unknown) {
    input.dispose()
    throw error
  } finally {
    signal.removeEventListener('abort', handleSetupAbort)
  }
}

async function createHtmlVideoSeekFrameReader(
  url: string,
  signal: AbortSignal
): Promise<OfflineVideoFrameReader> {
  const loaded: { video: HTMLVideoElement; objectUrl: string | null } =
    await loadHtmlVideoWithFallback(url, signal)
  const video: HTMLVideoElement = loaded.video
  const objectUrl: string | null = loaded.objectUrl
  video.pause()

  const width: number = Math.max(1, video.videoWidth)
  const height: number = Math.max(1, video.videoHeight)
  const outputCanvas: HTMLCanvasElement = document.createElement('canvas')
  outputCanvas.width = width
  outputCanvas.height = height
  const ctx: CanvasRenderingContext2D | null = outputCanvas.getContext('2d')
  if (!ctx) {
    cleanupHtmlVideo(video, objectUrl)
    throw new Error('Failed to create 2D canvas context for HTML video fallback')
  }

  const source: CanvasSource = new CanvasSource({
    resource: outputCanvas,
    label: url
  })
  const texture: Texture = new Texture({ source, label: url })
  const duration: number =
    Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0
  let readerDestroyed: boolean = false
  let hasDrawnFrame: boolean = false

  return {
    texture,
    async renderAt(elapsedSec: number, renderSignal?: AbortSignal): Promise<void> {
      if (readerDestroyed) return
      throwIfExportAborted(renderSignal)
      const targetSec: number = duration > 0 ? ((elapsedSec % duration) + duration) % duration : 0

      if (!hasDrawnFrame || Math.abs(video.currentTime - targetSec) > VIDEO_SEEK_EPSILON_SEC) {
        await seekHtmlVideo(video, targetSec, renderSignal)
      }
      if (readerDestroyed || source.destroyed) return
      throwIfExportAborted(renderSignal)

      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(video, 0, 0, width, height)
      source.update()
      hasDrawnFrame = true
    },
    async destroy(): Promise<void> {
      if (readerDestroyed) return
      readerDestroyed = true
      if (!texture.destroyed) {
        texture.destroy(true)
      }
      cleanupHtmlVideo(video, objectUrl)
    }
  }
}

function seekHtmlVideo(
  video: HTMLVideoElement,
  targetSec: number,
  signal?: AbortSignal,
  timeoutMs: number = VIDEO_LOAD_TIMEOUT_MS
): Promise<void> {
  throwIfExportAborted(signal)
  if (Math.abs(video.currentTime - targetSec) <= VIDEO_SEEK_EPSILON_SEC && video.readyState >= 2) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve: () => void, reject: (reason?: unknown) => void): void => {
    let settled: boolean = false
    const timerId: ReturnType<typeof setTimeout> = setTimeout((): void => {
      fail(new Error(`Timed out seeking background video to ${targetSec}s after ${timeoutMs}ms`))
    }, timeoutMs)

    const cleanup = (): void => {
      clearTimeout(timerId)
      signal?.removeEventListener('abort', handleSignalAbort)
      video.removeEventListener('seeked', handleSeeked)
      video.removeEventListener('error', handleError)
      video.removeEventListener('abort', handleAbort)
    }
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const handleSeeked = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const handleError = (): void => {
      fail(new Error(`Failed to seek background video to ${targetSec}s`))
    }
    const handleAbort = (): void => {
      fail(new DOMException('Background video seek aborted', 'AbortError'))
    }
    const handleSignalAbort = (): void => {
      fail(new StoryAbortError('Video export cancelled'))
    }
    signal?.addEventListener('abort', handleSignalAbort, { once: true })
    video.addEventListener('seeked', handleSeeked, { once: true })
    video.addEventListener('error', handleError, { once: true })
    video.addEventListener('abort', handleAbort, { once: true })
    video.currentTime = targetSec
  })
}

function throwIfExportAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new StoryAbortError('Video export cancelled')
  }
}

function awaitWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  if (signal.aborted) {
    return Promise.reject(new StoryAbortError('Video export cancelled'))
  }
  return new Promise<T>((resolve: (value: T) => void, reject: (reason?: unknown) => void): void => {
    const handleAbort = (): void => {
      reject(new StoryAbortError('Video export cancelled'))
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    promise.then(
      (value: T): void => {
        signal.removeEventListener('abort', handleAbort)
        resolve(value)
      },
      (error: unknown): void => {
        signal.removeEventListener('abort', handleAbort)
        reject(error)
      }
    )
  })
}
