import { ALL_FORMATS, BlobSource, CanvasSink, Input, UrlSource } from 'mediabunny'
import type { InputVideoTrack, Source, WrappedCanvas } from 'mediabunny'
import { CanvasSource, Sprite, Texture, VideoSource } from 'pixi.js'
import type { Application, Container } from 'pixi.js'
import { describeError, logger } from '@/lib/logger'
import {
  fetchProjectAssetBlob,
  isMssProtocolUrl,
  isVideoBackgroundPath,
  type FetchedProjectAssetBlob
} from '@/lib/projectAssetMedia'
import { loadProjectTexture } from '@/lib/projectImageLoader'
import { StoryAbortError } from './types'

export class StoryBackgroundVideoLoadError extends Error {
  readonly url: string
  readonly cause?: unknown

  constructor(url: string, detail: string, cause?: unknown) {
    super(`Failed to load background video ${url}: ${detail}`)
    this.name = 'StoryBackgroundVideoLoadError'
    this.url = url
    this.cause = cause
  }
}

export type RealtimeVideoHandle = {
  readonly texture: Texture
  play(): void
  pause(): void
  destroy(): void
}

export type OfflineVideoFrameReader = {
  readonly texture: Texture
  renderAt(elapsedSec: number, signal?: AbortSignal): Promise<void>
  destroy(): Promise<void>
}

export type BackgroundSpriteLike = {
  texture: Texture
  visible: boolean
  x: number
  y: number
  anchor: { set(x: number, y?: number): void }
  scale: { set(x: number, y?: number): void }
}

export type BackgroundMediaDeps = {
  loadImageTexture?: (url: string) => Promise<Texture>
  createRealtimeVideo?: (url: string, signal: AbortSignal) => Promise<RealtimeVideoHandle>
  createOfflineVideo?: (url: string, signal: AbortSignal) => Promise<OfflineVideoFrameReader>
  createSprite?: (texture: Texture) => BackgroundSpriteLike
}

type ActiveBackground =
  | {
      kind: 'image'
      key: string
      texture: Texture
    }
  | {
      kind: 'realtime-video'
      key: string
      handle: RealtimeVideoHandle
      texture: Texture
    }
  | {
      kind: 'offline-video'
      key: string
      reader: OfflineVideoFrameReader
      texture: Texture
      elapsedMs: number
      dirty: boolean
    }

export type BackgroundMediaController = {
  setBackground(backgroundKey: string, url: string): Promise<void>
  hide(): void
  pausePlayback(): void
  relayout(): void
  setPaused(paused: boolean): void
  waitUntilReady(): Promise<void> | void
  advanceOfflineTime(deltaMs: number): void
  syncOfflineFrame(signal?: AbortSignal): Promise<void>
  destroy(): void
}

export type CreateBackgroundMediaControllerOptions = {
  app: Application
  layer: Container
  offlineMode: boolean
  initialPaused?: boolean
  deps?: BackgroundMediaDeps
}

const VIDEO_LOAD_TIMEOUT_MS: number = 15_000
const VIDEO_SEEK_EPSILON_SEC: number = 0.004
const FRAME_TIMESTAMP_EPSILON_SEC: number = 1e-4

export function createBackgroundMediaController({
  app,
  layer,
  offlineMode,
  initialPaused = false,
  deps
}: CreateBackgroundMediaControllerOptions): BackgroundMediaController {
  const loadImageTexture: (url: string) => Promise<Texture> =
    deps?.loadImageTexture ?? loadProjectTexture
  const createRealtimeVideo: (url: string, signal: AbortSignal) => Promise<RealtimeVideoHandle> =
    deps?.createRealtimeVideo ?? createRealtimeVideoHandle
  const createOfflineVideo: (url: string, signal: AbortSignal) => Promise<OfflineVideoFrameReader> =
    deps?.createOfflineVideo ?? createOfflineVideoFrameReader
  const createSprite: (texture: Texture) => BackgroundSpriteLike =
    deps?.createSprite ??
    ((texture: Texture): BackgroundSpriteLike => {
      const created: Sprite = new Sprite({ texture })
      created.anchor.set(0.5)
      layer.addChild(created)
      return created
    })

  let sprite: BackgroundSpriteLike | null = null
  let active: ActiveBackground | null = null
  let paused: boolean = initialPaused
  let destroyed: boolean = false
  let loadToken: number = 0
  let activeLoadController: AbortController | null = null
  let pendingLoad: Promise<void> | null = null

  const abortActiveLoad = (): void => {
    activeLoadController?.abort()
    activeLoadController = null
  }

  return {
    setBackground(backgroundKey: string, url: string): Promise<void> {
      if (destroyed) return Promise.resolve()

      if (
        !offlineMode &&
        active?.kind === 'realtime-video' &&
        active.key === backgroundKey &&
        !active.texture.destroyed
      ) {
        loadToken += 1
        abortActiveLoad()
        pendingLoad = null
        if (sprite) {
          sprite.visible = true
          layoutBackgroundSprite(sprite, active.texture, app)
        }
        applyRealtimePlaybackState(active.handle, paused)
        return Promise.resolve()
      }

      const token: number = ++loadToken
      abortActiveLoad()
      const controller: AbortController = new AbortController()
      activeLoadController = controller

      const task: Promise<void> = (async (): Promise<void> => {
        try {
          const next: ActiveBackground = isVideoBackgroundPath(url)
            ? offlineMode
              ? await createOfflineVideoBackground(
                  backgroundKey,
                  url,
                  controller.signal,
                  createOfflineVideo
                )
              : await createRealtimeVideoBackground(
                  backgroundKey,
                  url,
                  controller.signal,
                  createRealtimeVideo
                )
            : await createImageBackground(backgroundKey, url, loadImageTexture)

          if (destroyed || token !== loadToken || controller.signal.aborted) {
            disposeActiveBackground(next)
            return
          }

          const previous: ActiveBackground | null = active
          active = next

          if (!sprite) {
            sprite = createSprite(next.texture)
          } else {
            sprite.texture = next.texture
          }
          sprite.visible = true
          layoutBackgroundSprite(sprite, next.texture, app)

          if (next.kind === 'realtime-video') {
            applyRealtimePlaybackState(next.handle, paused)
          }

          if (previous) {
            disposeActiveBackground(previous)
          }
        } catch (error: unknown) {
          if (destroyed || token !== loadToken || controller.signal.aborted) {
            return
          }
          throw error
        }
      })().finally((): void => {
        if (activeLoadController === controller) {
          activeLoadController = null
        }
        if (pendingLoad === task) {
          pendingLoad = null
        }
      })

      pendingLoad = task
      return task
    },
    hide(): void {
      loadToken += 1
      abortActiveLoad()
      pendingLoad = null
      if (sprite) {
        sprite.visible = false
      }
      if (active?.kind === 'realtime-video') {
        active.handle.pause()
      }
    },
    pausePlayback(): void {
      if (destroyed) return
      loadToken += 1
      abortActiveLoad()
      pendingLoad = null
      if (offlineMode) return
      if (active?.kind === 'realtime-video') {
        active.handle.pause()
      }
    },
    relayout(): void {
      if (destroyed || !sprite || !active || active.texture.destroyed) return
      layoutBackgroundSprite(sprite, active.texture, app)
    },
    setPaused(nextPaused: boolean): void {
      paused = nextPaused
      if (destroyed || offlineMode) return
      if (active?.kind === 'realtime-video' && sprite?.visible) {
        applyRealtimePlaybackState(active.handle, paused)
      }
    },
    waitUntilReady(): Promise<void> | void {
      return pendingLoad ?? undefined
    },
    advanceOfflineTime(deltaMs: number): void {
      if (!offlineMode || destroyed || active?.kind !== 'offline-video') return
      const clamped: number = Math.max(0, deltaMs)
      if (clamped === 0) return
      active.elapsedMs += clamped
      active.dirty = true
    },
    async syncOfflineFrame(signal?: AbortSignal): Promise<void> {
      if (!offlineMode || destroyed) return
      throwIfExportAborted(signal)
      if (pendingLoad) {
        await awaitWithAbort(pendingLoad, signal)
      }
      throwIfExportAborted(signal)
      if (destroyed || active?.kind !== 'offline-video' || !active.dirty) return
      const target: ActiveBackground = active
      const elapsedSec: number = target.elapsedMs / 1000
      target.dirty = false
      await target.reader.renderAt(elapsedSec, signal)
      throwIfExportAborted(signal)
      if (destroyed || active !== target || !sprite || target.texture.destroyed) return
      layoutBackgroundSprite(sprite, target.texture, app)
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      loadToken += 1
      abortActiveLoad()
      pendingLoad = null
      const current: ActiveBackground | null = active
      active = null
      sprite = null
      if (current) {
        disposeActiveBackground(current)
      }
    }
  }
}

async function createImageBackground(
  key: string,
  url: string,
  loadImageTexture: (url: string) => Promise<Texture>
): Promise<ActiveBackground> {
  const texture: Texture = await loadImageTexture(url)
  return {
    kind: 'image',
    key,
    texture
  }
}

async function createRealtimeVideoBackground(
  key: string,
  url: string,
  signal: AbortSignal,
  createRealtimeVideo: (url: string, signal: AbortSignal) => Promise<RealtimeVideoHandle>
): Promise<ActiveBackground> {
  const handle: RealtimeVideoHandle = await createRealtimeVideo(url, signal)
  return {
    kind: 'realtime-video',
    key,
    handle,
    texture: handle.texture
  }
}

async function createOfflineVideoBackground(
  key: string,
  url: string,
  signal: AbortSignal,
  createOfflineVideo: (url: string, signal: AbortSignal) => Promise<OfflineVideoFrameReader>
): Promise<ActiveBackground> {
  const reader: OfflineVideoFrameReader = await createOfflineVideo(url, signal)
  try {
    await reader.renderAt(0)
  } catch (error: unknown) {
    void reader.destroy()
    throw error
  }
  return {
    kind: 'offline-video',
    key,
    reader,
    texture: reader.texture,
    elapsedMs: 0,
    dirty: false
  }
}

function applyRealtimePlaybackState(handle: RealtimeVideoHandle, paused: boolean): void {
  if (paused) {
    handle.pause()
  } else {
    handle.play()
  }
}

function disposeActiveBackground(bg: ActiveBackground): void {
  if (bg.kind === 'image') {
    // Static image textures may be shared via PixiJS Assets cache or the range fallback LRU cache.
    return
  }
  if (bg.kind === 'realtime-video') {
    bg.handle.destroy()
    return
  }
  void bg.reader.destroy()
}

async function createRealtimeVideoHandle(
  url: string,
  signal: AbortSignal
): Promise<RealtimeVideoHandle> {
  const loaded: { video: HTMLVideoElement; objectUrl: string | null } =
    await loadHtmlVideoWithFallback(url, signal)
  const video: HTMLVideoElement = loaded.video
  const objectUrl: string | null = loaded.objectUrl

  let source: VideoSource | null = null
  let texture: Texture | null = null
  try {
    source = new VideoSource({
      resource: video,
      autoPlay: false,
      autoLoad: false,
      loop: true,
      muted: true,
      playsinline: true,
      updateFPS: 0,
      label: url
    })
    // PixiJS VideoSource only wires its play/pause/seeked listeners and frame-upload loop inside load().
    await source.load()
    if (signal.aborted) {
      throw new DOMException('Background video load aborted', 'AbortError')
    }
    texture = new Texture({ source, label: url })
  } catch (error: unknown) {
    video.pause()
    if (texture && !texture.destroyed) {
      texture.destroy(true)
    } else if (source && !source.destroyed) {
      source.destroy()
    }
    cleanupHtmlVideo(video, objectUrl)
    throw error
  }

  const activeSource: VideoSource = source
  const activeTexture: Texture = texture
  let handleDestroyed: boolean = false

  return {
    texture: activeTexture,
    play(): void {
      if (handleDestroyed) return
      if (video.paused) {
        void video.play().catch((): void => undefined)
      }
    },
    pause(): void {
      if (handleDestroyed) return
      video.pause()
      if (!activeSource.destroyed && video.readyState >= 2) {
        activeSource.update()
      }
    },
    destroy(): void {
      if (handleDestroyed) return
      handleDestroyed = true
      // Pause first so PixiJS VideoSource cancels any active requestVideoFrameCallback/ticker hook.
      video.pause()
      if (!activeTexture.destroyed) {
        activeTexture.destroy(true)
      }
      cleanupHtmlVideo(video, objectUrl)
    }
  }
}

async function loadHtmlVideoWithFallback(
  url: string,
  signal: AbortSignal
): Promise<{ video: HTMLVideoElement; objectUrl: string | null }> {
  throwIfAborted(signal)
  try {
    const video: HTMLVideoElement = await createAndLoadHtmlVideo(url, signal)
    return { video, objectUrl: null }
  } catch (primaryError: unknown) {
    if (signal.aborted) {
      throw primaryError
    }
    if (!isMssProtocolUrl(url)) {
      logger.error('asset.video_load_failed', {
        url,
        error: describeError(primaryError)
      })
      throw new StoryBackgroundVideoLoadError(url, formatErrorMessage(primaryError), primaryError)
    }

    logger.warn('asset.video_range_fallback', {
      url,
      primaryError: describeError(primaryError)
    })

    let fetched: FetchedProjectAssetBlob
    try {
      fetched = await fetchProjectAssetBlob(url, { signal })
    } catch (fetchError: unknown) {
      if (signal.aborted) {
        throw fetchError
      }
      logger.error('asset.video_load_failed', {
        url,
        primaryError: describeError(primaryError),
        fallbackError: describeError(fetchError)
      })
      throw new StoryBackgroundVideoLoadError(
        url,
        `${formatErrorMessage(primaryError)} (range fallback: ${formatErrorMessage(fetchError)})`,
        fetchError
      )
    }
    throwIfAborted(signal)
    const objectUrl: string = URL.createObjectURL(fetched.blob)
    try {
      const video: HTMLVideoElement = await createAndLoadHtmlVideo(objectUrl, signal)
      return { video, objectUrl }
    } catch (fallbackError: unknown) {
      URL.revokeObjectURL(objectUrl)
      if (signal.aborted) {
        throw fallbackError
      }
      logger.error('asset.video_load_failed', {
        url,
        primaryError: describeError(primaryError),
        fallbackError: describeError(fallbackError)
      })
      throw new StoryBackgroundVideoLoadError(
        url,
        `${formatErrorMessage(primaryError)} (range fallback: ${formatErrorMessage(fallbackError)})`,
        fallbackError
      )
    }
  }
}

function createAndLoadHtmlVideo(
  src: string,
  signal: AbortSignal,
  timeoutMs: number = VIDEO_LOAD_TIMEOUT_MS
): Promise<HTMLVideoElement> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('Background video load aborted', 'AbortError'))
  }

  return new Promise<HTMLVideoElement>(
    (resolve: (value: HTMLVideoElement) => void, reject: (reason?: unknown) => void): void => {
      const video: HTMLVideoElement = document.createElement('video')
      video.muted = true
      video.defaultMuted = true
      video.loop = true
      video.playsInline = true
      video.crossOrigin = 'anonymous'
      video.preload = 'auto'

      let settled: boolean = false
      const timerId: ReturnType<typeof setTimeout> = setTimeout((): void => {
        fail(new Error(`Timed out loading background video after ${timeoutMs}ms`))
      }, timeoutMs)

      const cleanupListeners = (): void => {
        clearTimeout(timerId)
        signal.removeEventListener('abort', handleSignalAbort)
        video.removeEventListener('loadeddata', handleLoadedData)
        video.removeEventListener('canplay', handleCanPlay)
        video.removeEventListener('error', handleError)
      }

      const fail = (error: unknown): void => {
        if (settled) return
        settled = true
        cleanupListeners()
        cleanupHtmlVideo(video, null)
        reject(error)
      }

      const succeed = (): void => {
        if (settled) return
        settled = true
        cleanupListeners()
        resolve(video)
      }

      const handleLoadedData = (): void => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          succeed()
        }
      }

      const handleCanPlay = (): void => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          succeed()
          return
        }
        fail(new Error('Background video has no decodable video track'))
      }

      const handleError = (): void => {
        const code: number | undefined = video.error?.code
        fail(new Error(`Video element failed to load (code=${code ?? 'unknown'})`))
      }

      const handleSignalAbort = (): void => {
        fail(new DOMException('Background video load aborted', 'AbortError'))
      }

      signal.addEventListener('abort', handleSignalAbort, { once: true })
      video.addEventListener('loadeddata', handleLoadedData)
      video.addEventListener('canplay', handleCanPlay)
      video.addEventListener('error', handleError)
      video.src = src
      video.load()
    }
  )
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function cleanupHtmlVideo(video: HTMLVideoElement, objectUrl: string | null): void {
  try {
    video.pause()
    video.removeAttribute('src')
    video.load()
  } catch {
    // Ignore cleanup errors on detached media elements.
  }
  if (objectUrl) {
    URL.revokeObjectURL(objectUrl)
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new DOMException('Background video load aborted', 'AbortError')
  }
}

async function createOfflineVideoFrameReader(
  url: string,
  signal: AbortSignal
): Promise<OfflineVideoFrameReader> {
  throwIfAborted(signal)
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

async function openMediabunnyInputWithSource(source: Source): Promise<Input> {
  const input: Input = new Input({
    formats: ALL_FORMATS,
    source
  })
  try {
    const track: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!track) {
      input.dispose()
      throw new Error('Video file has no video track')
    }
    return input
  } catch (error: unknown) {
    input.dispose()
    throw error
  }
}

async function openMediabunnyInput(url: string, signal: AbortSignal): Promise<Input> {
  throwIfAborted(signal)
  try {
    return await openMediabunnyInputWithSource(new UrlSource(url))
  } catch (primaryError: unknown) {
    if (signal.aborted || !isMssProtocolUrl(url)) {
      throw primaryError
    }
    const fetched: FetchedProjectAssetBlob = await fetchProjectAssetBlob(url, { signal })
    throwIfAborted(signal)
    return await openMediabunnyInputWithSource(new BlobSource(fetched.blob))
  }
}

async function createMediabunnyFrameReader(
  url: string,
  signal: AbortSignal
): Promise<OfflineVideoFrameReader> {
  const input: Input = await openMediabunnyInput(url, signal)
  try {
    const videoTrack: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!videoTrack) {
      throw new Error('Video file has no video track')
    }
    const decodable: boolean = await videoTrack.canDecode()
    if (!decodable) {
      throw new Error('Video codec is not decodable via WebCodecs')
    }
    throwIfAborted(signal)

    const firstTimestamp: number = await videoTrack.getFirstTimestamp()
    const totalDuration: number = await videoTrack.computeDuration()
    const loopDuration: number = Math.max(0, totalDuration - firstTimestamp)
    const width: number = Math.max(1, videoTrack.displayWidth)
    const height: number = Math.max(1, videoTrack.displayHeight)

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
        await closeIterator()
        if (!texture.destroyed) {
          texture.destroy(true)
        }
        input.dispose()
      }
    }
  } catch (error: unknown) {
    input.dispose()
    throw error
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
  signal?: AbortSignal
): Promise<void> {
  throwIfExportAborted(signal)
  if (Math.abs(video.currentTime - targetSec) <= VIDEO_SEEK_EPSILON_SEC && video.readyState >= 2) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve: () => void, reject: (reason?: unknown) => void): void => {
    const cleanup = (): void => {
      signal?.removeEventListener('abort', handleSignalAbort)
      video.removeEventListener('seeked', handleSeeked)
      video.removeEventListener('error', handleError)
      video.removeEventListener('abort', handleAbort)
    }
    const handleSeeked = (): void => {
      cleanup()
      resolve()
    }
    const handleError = (): void => {
      cleanup()
      reject(new Error(`Failed to seek background video to ${targetSec}s`))
    }
    const handleAbort = (): void => {
      cleanup()
      reject(new DOMException('Background video seek aborted', 'AbortError'))
    }
    const handleSignalAbort = (): void => {
      cleanup()
      reject(new StoryAbortError('Video export cancelled'))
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

export function layoutBackgroundSprite(
  sprite: BackgroundSpriteLike,
  texture: Texture,
  app: Application
): void {
  const textureWidth: number = texture.width
  const textureHeight: number = texture.height
  const screenWidth: number = app.screen.width
  const screenHeight: number = app.screen.height
  if (textureWidth <= 0 || textureHeight <= 0 || screenWidth <= 0 || screenHeight <= 0) {
    return
  }

  sprite.x = screenWidth / 2
  sprite.y = screenHeight / 2
  sprite.scale.set(
    textureWidth / textureHeight > screenWidth / screenHeight
      ? screenHeight / textureHeight
      : screenWidth / textureWidth
  )
}
