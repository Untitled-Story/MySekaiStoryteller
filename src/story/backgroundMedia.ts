import { ALL_FORMATS, BlobSource, CanvasSink, Input, UrlSource } from 'mediabunny'
import type { InputVideoTrack, WrappedCanvas } from 'mediabunny'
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

type ActiveBackground =
  | {
      kind: 'image'
      key: string
      texture: Texture
    }
  | {
      kind: 'realtime-video'
      key: string
      video: HTMLVideoElement
      source: VideoSource
      texture: Texture
      objectUrl: string | null
    }
  | {
      kind: 'offline-video'
      key: string
      reader: OfflineVideoFrameReader
      texture: Texture
      elapsedMs: number
      dirty: boolean
    }

type OfflineVideoFrameReader = {
  readonly texture: Texture
  renderAt(elapsedSec: number): Promise<void>
  destroy(): Promise<void>
}

export type BackgroundMediaController = {
  setBackground(backgroundKey: string, url: string): Promise<void>
  hide(): void
  relayout(): void
  setPaused(paused: boolean): void
  advanceOfflineTime(deltaMs: number): void
  syncOfflineFrame(): Promise<void>
  destroy(): void
}

export type CreateBackgroundMediaControllerOptions = {
  app: Application
  layer: Container
  offlineMode: boolean
  initialPaused?: boolean
}

const VIDEO_SEEK_EPSILON_SEC: number = 0.004
const FRAME_TIMESTAMP_EPSILON_SEC: number = 1e-4

export function createBackgroundMediaController({
  app,
  layer,
  offlineMode,
  initialPaused = false
}: CreateBackgroundMediaControllerOptions): BackgroundMediaController {
  let sprite: Sprite | null = null
  let active: ActiveBackground | null = null
  let paused: boolean = initialPaused
  let destroyed: boolean = false
  let loadToken: number = 0

  return {
    async setBackground(backgroundKey: string, url: string): Promise<void> {
      if (destroyed) return

      if (
        !offlineMode &&
        active?.kind === 'realtime-video' &&
        active.key === backgroundKey &&
        !active.texture.destroyed
      ) {
        if (sprite) {
          sprite.visible = true
          layoutBackgroundSprite(sprite, active.texture, app)
        }
        syncRealtimeVideoPlayback(active.video, active.source, paused)
        return
      }

      const token: number = ++loadToken
      const next: ActiveBackground = isVideoBackgroundPath(url)
        ? offlineMode
          ? await createOfflineVideoBackground(backgroundKey, url)
          : await createRealtimeVideoBackground(backgroundKey, url, paused)
        : await createImageBackground(backgroundKey, url)

      if (destroyed || token !== loadToken) {
        disposeActiveBackground(next)
        return
      }

      const previous: ActiveBackground | null = active
      active = next

      if (!sprite) {
        sprite = new Sprite({ texture: next.texture })
        sprite.anchor.set(0.5)
        layer.addChild(sprite)
      } else {
        sprite.texture = next.texture
      }
      sprite.visible = true
      layoutBackgroundSprite(sprite, next.texture, app)

      if (previous) {
        disposeActiveBackground(previous)
      }
    },
    hide(): void {
      loadToken += 1
      if (sprite) {
        sprite.visible = false
      }
      if (active?.kind === 'realtime-video') {
        active.video.pause()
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
        syncRealtimeVideoPlayback(active.video, active.source, paused)
      }
    },
    advanceOfflineTime(deltaMs: number): void {
      if (!offlineMode || destroyed || active?.kind !== 'offline-video') return
      const clamped: number = Math.max(0, deltaMs)
      if (clamped === 0) return
      active.elapsedMs += clamped
      active.dirty = true
    },
    async syncOfflineFrame(): Promise<void> {
      if (!offlineMode || destroyed || active?.kind !== 'offline-video') return
      if (!active.dirty) return
      const target: ActiveBackground = active
      const elapsedSec: number = target.elapsedMs / 1000
      target.dirty = false
      await target.reader.renderAt(elapsedSec)
      if (destroyed || active !== target || !sprite || target.texture.destroyed) return
      layoutBackgroundSprite(sprite, target.texture, app)
    },
    destroy(): void {
      if (destroyed) return
      destroyed = true
      loadToken += 1
      const current: ActiveBackground | null = active
      active = null
      sprite = null
      if (current) {
        disposeActiveBackground(current)
      }
    }
  }
}

async function createImageBackground(key: string, url: string): Promise<ActiveBackground> {
  const texture: Texture = await loadProjectTexture(url)
  return {
    kind: 'image',
    key,
    texture
  }
}

async function createRealtimeVideoBackground(
  key: string,
  url: string,
  paused: boolean
): Promise<ActiveBackground> {
  const { video, objectUrl } = await loadHtmlVideoWithFallback(url)
  try {
    const source: VideoSource = new VideoSource({
      resource: video,
      autoPlay: false,
      autoLoad: false,
      loop: true,
      muted: true,
      playsinline: true,
      updateFPS: 0,
      label: url
    })
    const texture: Texture = new Texture({ source, label: url })
    syncRealtimeVideoPlayback(video, source, paused)
    return {
      kind: 'realtime-video',
      key,
      video,
      source,
      texture,
      objectUrl
    }
  } catch (error: unknown) {
    cleanupHtmlVideo(video, objectUrl)
    throw error
  }
}

async function createOfflineVideoBackground(key: string, url: string): Promise<ActiveBackground> {
  const reader: OfflineVideoFrameReader = await createOfflineVideoFrameReader(url)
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

function syncRealtimeVideoPlayback(
  video: HTMLVideoElement,
  source: VideoSource,
  paused: boolean
): void {
  if (paused) {
    video.pause()
    if (!source.destroyed && video.readyState >= 2) {
      source.update()
    }
    return
  }

  if (video.paused) {
    void video.play().catch((): void => undefined)
  }
}

function disposeActiveBackground(bg: ActiveBackground): void {
  if (bg.kind === 'image') {
    // Static image textures may be shared via PixiJS Assets cache or the range fallback LRU cache.
    return
  }
  if (bg.kind === 'realtime-video') {
    if (!bg.texture.destroyed) {
      bg.texture.destroy(true)
    }
    cleanupHtmlVideo(bg.video, bg.objectUrl)
    return
  }
  void bg.reader.destroy()
}

async function loadHtmlVideoWithFallback(
  url: string
): Promise<{ video: HTMLVideoElement; objectUrl: string | null }> {
  try {
    const video: HTMLVideoElement = await createAndLoadHtmlVideo(url)
    return { video, objectUrl: null }
  } catch (primaryError: unknown) {
    if (!isMssProtocolUrl(url)) {
      throw primaryError
    }

    logger.warn('asset.video_range_fallback', {
      url,
      primaryError: describeError(primaryError)
    })

    const fetched: FetchedProjectAssetBlob = await fetchProjectAssetBlob(url)
    const objectUrl: string = URL.createObjectURL(fetched.blob)
    try {
      const video: HTMLVideoElement = await createAndLoadHtmlVideo(objectUrl)
      return { video, objectUrl }
    } catch (fallbackError: unknown) {
      URL.revokeObjectURL(objectUrl)
      throw new Error(
        `Failed to load background video ${url}: ${describeError(primaryError)} (range fallback: ${describeError(fallbackError)})`
      )
    }
  }
}

function createAndLoadHtmlVideo(src: string): Promise<HTMLVideoElement> {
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
      const cleanupListeners = (): void => {
        video.removeEventListener('loadeddata', handleReady)
        video.removeEventListener('canplay', handleReady)
        video.removeEventListener('error', handleError)
      }
      const handleReady = (): void => {
        if (settled) return
        if (video.videoWidth <= 0 || video.videoHeight <= 0) return
        settled = true
        cleanupListeners()
        resolve(video)
      }
      const handleError = (): void => {
        if (settled) return
        settled = true
        cleanupListeners()
        const code: number | undefined = video.error?.code
        cleanupHtmlVideo(video, null)
        reject(new Error(`Video element failed to load (code=${code ?? 'unknown'})`))
      }

      video.addEventListener('loadeddata', handleReady)
      video.addEventListener('canplay', handleReady)
      video.addEventListener('error', handleError)
      video.src = src
      video.load()
    }
  )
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

async function createOfflineVideoFrameReader(url: string): Promise<OfflineVideoFrameReader> {
  try {
    return await createMediabunnyFrameReader(url)
  } catch (error: unknown) {
    logger.warn('export.video_background_mediabunny_fallback', {
      url,
      error: describeError(error)
    })
    return await createHtmlVideoSeekFrameReader(url)
  }
}

async function openMediabunnyInput(url: string): Promise<Input> {
  const tryUrlInput = async (): Promise<Input> => {
    const input: Input = new Input({
      formats: ALL_FORMATS,
      source: new UrlSource(url)
    })
    const track: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!track) {
      input.dispose()
      throw new Error('Video file has no video track')
    }
    return input
  }

  try {
    return await tryUrlInput()
  } catch (primaryError: unknown) {
    if (!isMssProtocolUrl(url)) {
      throw primaryError
    }
    const fetched: FetchedProjectAssetBlob = await fetchProjectAssetBlob(url)
    const input: Input = new Input({
      formats: ALL_FORMATS,
      source: new BlobSource(fetched.blob)
    })
    const track: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!track) {
      input.dispose()
      throw new Error('Video file has no video track')
    }
    return input
  }
}

async function createMediabunnyFrameReader(url: string): Promise<OfflineVideoFrameReader> {
  const input: Input = await openMediabunnyInput(url)
  try {
    const videoTrack: InputVideoTrack | null = await input.getPrimaryVideoTrack()
    if (!videoTrack) {
      throw new Error('Video file has no video track')
    }
    const decodable: boolean = await videoTrack.canDecode()
    if (!decodable) {
      throw new Error('Video codec is not decodable via WebCodecs')
    }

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
    const sink: CanvasSink = new CanvasSink(videoTrack, { poolSize: 4 })

    let iterator: AsyncGenerator<WrappedCanvas, void, unknown> | null = null
    let currentFrame: WrappedCanvas | null = null
    let peekFrame: WrappedCanvas | null = null
    let lastDrawnTimestamp: number | null = null
    let readerDestroyed: boolean = false

    const closeIterator = async (): Promise<void> => {
      const activeIterator: AsyncGenerator<WrappedCanvas, void, unknown> | null = iterator
      iterator = null
      currentFrame = null
      peekFrame = null
      if (activeIterator) {
        try {
          await activeIterator.return()
        } catch {
          // Ignore teardown errors from an already-closed generator.
        }
      }
    }

    const openIteratorFromStart = async (): Promise<void> => {
      await closeIterator()
      iterator = sink.canvases(firstTimestamp)
      const firstResult = await iterator.next()
      if (!firstResult.done) {
        currentFrame = firstResult.value
        const secondResult = await iterator.next()
        peekFrame = secondResult.done ? null : secondResult.value
      }
    }

    const drawFrame = (frame: WrappedCanvas): void => {
      if (lastDrawnTimestamp === frame.timestamp) return
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(frame.canvas, 0, 0, width, height)
      if (!source.destroyed) {
        source.update()
      }
      lastDrawnTimestamp = frame.timestamp
    }

    return {
      texture,
      async renderAt(elapsedSec: number): Promise<void> {
        if (readerDestroyed) return
        const targetSec: number =
          loopDuration > 0
            ? firstTimestamp + (((elapsedSec % loopDuration) + loopDuration) % loopDuration)
            : firstTimestamp

        if (
          !iterator ||
          !currentFrame ||
          targetSec + FRAME_TIMESTAMP_EPSILON_SEC < currentFrame.timestamp
        ) {
          await openIteratorFromStart()
        }

        while (
          iterator &&
          peekFrame &&
          peekFrame.timestamp <= targetSec + FRAME_TIMESTAMP_EPSILON_SEC
        ) {
          currentFrame = peekFrame
          const nextResult = await iterator.next()
          peekFrame = nextResult.done ? null : nextResult.value
        }

        if (currentFrame) {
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

async function createHtmlVideoSeekFrameReader(url: string): Promise<OfflineVideoFrameReader> {
  const { video, objectUrl } = await loadHtmlVideoWithFallback(url)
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
    async renderAt(elapsedSec: number): Promise<void> {
      if (readerDestroyed) return
      const targetSec: number = duration > 0 ? ((elapsedSec % duration) + duration) % duration : 0

      if (!hasDrawnFrame || Math.abs(video.currentTime - targetSec) > VIDEO_SEEK_EPSILON_SEC) {
        await seekHtmlVideo(video, targetSec)
      }
      if (readerDestroyed) return

      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(video, 0, 0, width, height)
      if (!source.destroyed) {
        source.update()
      }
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

function seekHtmlVideo(video: HTMLVideoElement, targetSec: number): Promise<void> {
  if (Math.abs(video.currentTime - targetSec) <= VIDEO_SEEK_EPSILON_SEC && video.readyState >= 2) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve: () => void, reject: (reason?: unknown) => void): void => {
    const cleanup = (): void => {
      video.removeEventListener('seeked', handleSeeked)
      video.removeEventListener('error', handleError)
    }
    const handleSeeked = (): void => {
      cleanup()
      resolve()
    }
    const handleError = (): void => {
      cleanup()
      reject(new Error(`Failed to seek background video to ${targetSec}s`))
    }
    video.addEventListener('seeked', handleSeeked, { once: true })
    video.addEventListener('error', handleError, { once: true })
    video.currentTime = targetSec
  })
}

export function layoutBackgroundSprite(sprite: Sprite, texture: Texture, app: Application): void {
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
