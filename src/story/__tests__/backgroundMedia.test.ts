import assert from 'node:assert/strict'
import test from 'node:test'
import type { Application, Container, Texture } from 'pixi.js'
import {
  createBackgroundMediaController,
  layoutBackgroundSprite,
  type BackgroundMediaController,
  type BackgroundSpriteLike,
  type OfflineVideoFrameReader,
  type RealtimeVideoHandle
} from '../backgroundMedia'
import { StoryAbortError } from '../types'

type Deferred<T> = {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = (): void => undefined
  let rejectFn: (error: unknown) => void = (): void => undefined
  const promise: Promise<T> = new Promise<T>(
    (resolve: (value: T) => void, reject: (error: unknown) => void): void => {
      resolveFn = resolve
      rejectFn = reject
    }
  )
  return { promise, resolve: resolveFn, reject: rejectFn }
}

function createFakeTexture(width: number, height: number): Texture {
  return {
    width,
    height,
    destroyed: false
  } as unknown as Texture
}

function createFakeApp(width: number, height: number): Application {
  return {
    screen: { width, height }
  } as unknown as Application
}

function createFakeLayer(): Container {
  return {} as unknown as Container
}

function createFakeSprite(texture: Texture): BackgroundSpriteLike & {
  scaleX: number
  scaleY: number
} {
  const sprite: BackgroundSpriteLike & { scaleX: number; scaleY: number } = {
    texture,
    visible: true,
    x: 0,
    y: 0,
    scaleX: 1,
    scaleY: 1,
    anchor: {
      set: (): void => undefined
    },
    scale: {
      set: (x: number, y?: number): void => {
        sprite.scaleX = x
        sprite.scaleY = y ?? x
      }
    }
  }
  return sprite
}

type FakeRealtimeVideo = RealtimeVideoHandle & {
  playCount: number
  pauseCount: number
  destroyedCount: number
}

function createFakeRealtimeVideo(width: number = 1920, height: number = 1080): FakeRealtimeVideo {
  const texture: Texture = createFakeTexture(width, height)
  const handle: FakeRealtimeVideo = {
    texture,
    playCount: 0,
    pauseCount: 0,
    destroyedCount: 0,
    play(): void {
      handle.playCount += 1
    },
    pause(): void {
      handle.pauseCount += 1
    },
    destroy(): void {
      handle.destroyedCount += 1
      ;(texture as unknown as { destroyed: boolean }).destroyed = true
    }
  }
  return handle
}

test('layoutBackgroundSprite centers and cover-scales textures safely', (): void => {
  const app: Application = createFakeApp(1920, 1080)
  const wideTexture: Texture = createFakeTexture(3840, 1080)
  const sprite: BackgroundSpriteLike & { scaleX: number; scaleY: number } =
    createFakeSprite(wideTexture)

  layoutBackgroundSprite(sprite, wideTexture, app)
  assert.equal(sprite.x, 960)
  assert.equal(sprite.y, 540)
  assert.equal(sprite.scaleX, 1)

  const tallTexture: Texture = createFakeTexture(960, 1080)
  layoutBackgroundSprite(sprite, tallTexture, app)
  assert.equal(sprite.scaleX, 2)

  // Zero-sized textures must not produce NaN/Infinity scales.
  const emptyTexture: Texture = createFakeTexture(0, 0)
  layoutBackgroundSprite(sprite, emptyTexture, app)
  assert.equal(sprite.scaleX, 2)
})

test('realtime video honors pause toggles that arrive during async load', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const deferred: Deferred<RealtimeVideoHandle> = createDeferred<RealtimeVideoHandle>()
  const handle: FakeRealtimeVideo = createFakeRealtimeVideo()
  let createdSprite: (BackgroundSpriteLike & { scaleX: number; scaleY: number }) | null = null

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    initialPaused: false,
    deps: {
      createRealtimeVideo: (): Promise<RealtimeVideoHandle> => deferred.promise,
      createSprite: (texture: Texture): BackgroundSpriteLike => {
        createdSprite = createFakeSprite(texture)
        return createdSprite
      }
    }
  })

  const loadPromise: Promise<void> = controller.setBackground(
    'bg-video',
    'mss://localhost/assets/backgrounds/bg.mp4'
  )
  // User pauses while the video is still loading.
  controller.setPaused(true)
  deferred.resolve(handle)
  await loadPromise

  assert.equal(handle.playCount, 0)
  assert.equal(handle.pauseCount, 1)
  assert.equal(createdSprite !== null, true)

  controller.setPaused(false)
  assert.equal(handle.playCount, 1)

  controller.pausePlayback()
  assert.equal(handle.pauseCount, 2)

  controller.destroy()
  assert.equal(handle.destroyedCount, 1)
})

test('fast-path reuse cancels superseded in-flight load and prevents stale overwrite', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const firstHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const secondDeferred: Deferred<RealtimeVideoHandle> = createDeferred<RealtimeVideoHandle>()
  const secondHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  let secondSignalAborted: boolean = false
  let callCount: number = 0
  const sprites: BackgroundSpriteLike[] = []

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    deps: {
      createRealtimeVideo: (_url: string, signal: AbortSignal): Promise<RealtimeVideoHandle> => {
        callCount += 1
        if (callCount === 1) {
          return Promise.resolve(firstHandle)
        }
        signal.addEventListener('abort', (): void => {
          secondSignalAborted = true
        })
        return secondDeferred.promise
      },
      createSprite: (texture: Texture): BackgroundSpriteLike => {
        const created: BackgroundSpriteLike = createFakeSprite(texture)
        sprites.push(created)
        return created
      }
    }
  })

  await controller.setBackground('bg-a', 'mss://localhost/assets/backgrounds/a.mp4')
  const staleLoad: Promise<void> = controller.setBackground(
    'bg-b',
    'mss://localhost/assets/backgrounds/b.mp4'
  )
  // Switch back to bg-a via fast-path before bg-b finishes loading.
  await controller.setBackground('bg-a', 'mss://localhost/assets/backgrounds/a.mp4')
  assert.equal(secondSignalAborted, true)

  secondDeferred.resolve(secondHandle)
  await staleLoad

  assert.equal(secondHandle.destroyedCount, 1)
  assert.equal(firstHandle.destroyedCount, 0)
  assert.equal(sprites[0]?.texture, firstHandle.texture)

  controller.destroy()
})

test('offline video waits for pending load and renders frames deterministically on sync', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const deferred: Deferred<OfflineVideoFrameReader> = createDeferred<OfflineVideoFrameReader>()
  const renderedTimes: number[] = []
  let destroyed: boolean = false
  const texture: Texture = createFakeTexture(1920, 1080)
  const reader: OfflineVideoFrameReader = {
    texture,
    async renderAt(elapsedSec: number): Promise<void> {
      renderedTimes.push(elapsedSec)
    },
    async destroy(): Promise<void> {
      destroyed = true
    }
  }

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: true,
    deps: {
      createOfflineVideo: (): Promise<OfflineVideoFrameReader> => deferred.promise,
      createSprite: (nextTexture: Texture): BackgroundSpriteLike => createFakeSprite(nextTexture)
    }
  })

  const setPromise: Promise<void> = controller.setBackground(
    'loop',
    'mss://localhost/assets/backgrounds/loop.mp4'
  )
  const readyWait: Promise<void> | void = controller.waitUntilReady()
  assert.ok(readyWait instanceof Promise)

  // Start syncing before the load finishes; syncOfflineFrame must await pendingLoad.
  const syncBeforeReady: Promise<void> = controller.syncOfflineFrame()
  deferred.resolve(reader)
  await Promise.all([setPromise, readyWait, syncBeforeReady])

  assert.deepEqual(renderedTimes, [0])

  // Multiple sub-steps accumulate before a single render sync.
  controller.advanceOfflineTime(10)
  controller.advanceOfflineTime(23.3)
  await controller.syncOfflineFrame()
  await controller.syncOfflineFrame() // Clean frame should not re-render.
  assert.equal(renderedTimes.length, 2)
  assert.ok(Math.abs(renderedTimes[1] - 0.0333) < 1e-6)

  controller.destroy()
  assert.equal(destroyed, true)
})

test('superseded setBackground silently exits on AbortError while active errors still reject', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const secondHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const sprites: BackgroundSpriteLike[] = []
  let callIndex: number = 0

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    deps: {
      createRealtimeVideo: (_url: string, signal: AbortSignal): Promise<RealtimeVideoHandle> => {
        callIndex += 1
        if (callIndex === 1) {
          return new Promise<RealtimeVideoHandle>(
            (
              _resolve: (value: RealtimeVideoHandle) => void,
              reject: (reason?: unknown) => void
            ): void => {
              signal.addEventListener('abort', (): void => {
                reject(new DOMException('Background video load aborted', 'AbortError'))
              })
            }
          )
        }
        if (callIndex === 2) {
          return Promise.resolve(secondHandle)
        }
        return Promise.reject(new Error('decoder unavailable'))
      },
      createSprite: (texture: Texture): BackgroundSpriteLike => {
        const created: BackgroundSpriteLike = createFakeSprite(texture)
        sprites.push(created)
        return created
      }
    }
  })

  const firstLoad: Promise<void> = controller.setBackground(
    'bg-a',
    'mss://localhost/assets/backgrounds/a.mp4'
  )
  const secondLoad: Promise<void> = controller.setBackground(
    'bg-b',
    'mss://localhost/assets/backgrounds/b.mp4'
  )

  // First load was superseded and aborted; it must resolve cleanly instead of failing Parallel.
  await Promise.all([firstLoad, secondLoad])
  assert.equal(sprites[0]?.texture, secondHandle.texture)

  // A genuine error on the active load must still reject.
  await assert.rejects(
    controller.setBackground('bg-c', 'mss://localhost/assets/backgrounds/c.mp4'),
    /decoder unavailable/
  )

  controller.destroy()
})

test('pausePlayback aborts in-flight background load while preserving visible frame', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const firstHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const lateDeferred: Deferred<RealtimeVideoHandle> = createDeferred<RealtimeVideoHandle>()
  const lateHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const sprites: BackgroundSpriteLike[] = []
  let secondAborted: boolean = false
  let callIndex: number = 0

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    deps: {
      createRealtimeVideo: (_url: string, signal: AbortSignal): Promise<RealtimeVideoHandle> => {
        callIndex += 1
        if (callIndex === 1) return Promise.resolve(firstHandle)
        signal.addEventListener('abort', (): void => {
          secondAborted = true
        })
        return lateDeferred.promise
      },
      createSprite: (texture: Texture): BackgroundSpriteLike => {
        const created: BackgroundSpriteLike = createFakeSprite(texture)
        sprites.push(created)
        return created
      }
    }
  })

  await controller.setBackground('bg-a', 'mss://localhost/assets/backgrounds/a.mp4')
  const pending: Promise<void> = controller.setBackground(
    'bg-b',
    'mss://localhost/assets/backgrounds/b.mp4'
  )

  controller.pausePlayback()
  assert.equal(secondAborted, true)
  assert.equal(sprites[0]?.visible, true)
  assert.equal(firstHandle.pauseCount, 1)

  lateDeferred.resolve(lateHandle)
  await pending
  assert.equal(lateHandle.playCount, 0)
  assert.equal(lateHandle.destroyedCount, 1)
  assert.equal(sprites[0]?.texture, firstHandle.texture)

  controller.destroy()
})

test('syncOfflineFrame rejects promptly when export AbortSignal aborts during render', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const texture: Texture = createFakeTexture(1920, 1080)
  let renderCalls: number = 0
  const reader: OfflineVideoFrameReader = {
    texture,
    renderAt(_elapsedSec: number, signal?: AbortSignal): Promise<void> {
      renderCalls += 1
      if (renderCalls === 1) return Promise.resolve()
      return new Promise<void>((_resolve: () => void, reject: (reason?: unknown) => void): void => {
        signal?.addEventListener('abort', (): void => {
          reject(new StoryAbortError('Video export cancelled'))
        })
      })
    },
    async destroy(): Promise<void> {
      return undefined
    }
  }

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: true,
    deps: {
      createOfflineVideo: (): Promise<OfflineVideoFrameReader> => Promise.resolve(reader),
      createSprite: (nextTexture: Texture): BackgroundSpriteLike => createFakeSprite(nextTexture)
    }
  })

  await controller.setBackground('loop', 'mss://localhost/assets/backgrounds/loop.mp4')
  controller.advanceOfflineTime(33)

  const exportAbort: AbortController = new AbortController()
  const syncPromise: Promise<void> = controller.syncOfflineFrame(exportAbort.signal)
  exportAbort.abort()

  await assert.rejects(syncPromise, StoryAbortError)
  controller.destroy()
})

test('realtime video reads live isPaused getter after pause and restart', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const handle: FakeRealtimeVideo = createFakeRealtimeVideo()
  let livePaused: boolean = true

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    initialPaused: livePaused,
    isPaused: (): boolean => livePaused,
    deps: {
      createRealtimeVideo: (): Promise<RealtimeVideoHandle> => Promise.resolve(handle),
      createSprite: (texture: Texture): BackgroundSpriteLike => createFakeSprite(texture)
    }
  })

  await controller.setBackground('bg-a', 'mss://localhost/assets/backgrounds/a.mp4')
  assert.equal(handle.pauseCount, 1)
  assert.equal(handle.playCount, 0)

  // Simulate StoryDispatcher.cancel(): clock.interrupt() clears livePaused without emitting resume.
  controller.pausePlayback()
  livePaused = false
  await controller.setBackground('bg-a', 'mss://localhost/assets/backgrounds/a.mp4')
  assert.equal(handle.playCount, 1)

  controller.destroy()
})

test('hide aborts in-flight loads, pauses video, and blocks unpause while hidden', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const firstHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const deferred: Deferred<RealtimeVideoHandle> = createDeferred<RealtimeVideoHandle>()
  const lateHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const sprites: BackgroundSpriteLike[] = []
  let aborted: boolean = false
  let callIndex: number = 0

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    deps: {
      createRealtimeVideo: (_url: string, signal: AbortSignal): Promise<RealtimeVideoHandle> => {
        callIndex += 1
        if (callIndex === 1) return Promise.resolve(firstHandle)
        signal.addEventListener('abort', (): void => {
          aborted = true
        })
        return deferred.promise
      },
      createSprite: (texture: Texture): BackgroundSpriteLike => {
        const created: BackgroundSpriteLike = createFakeSprite(texture)
        sprites.push(created)
        return created
      }
    }
  })

  await controller.setBackground('bg-a', 'mss://localhost/assets/backgrounds/a.mp4')
  const pending: Promise<void> = controller.setBackground(
    'bg-b',
    'mss://localhost/assets/backgrounds/b.mp4'
  )

  controller.hide()
  assert.equal(aborted, true)
  assert.equal(sprites[0]?.visible, false)
  assert.equal(firstHandle.pauseCount, 1)

  // Unpausing while hidden must not resume playback.
  controller.setPaused(false)
  assert.equal(firstHandle.playCount, 1)

  deferred.resolve(lateHandle)
  await pending
  assert.equal(lateHandle.destroyedCount, 1)
  assert.equal(sprites[0]?.texture, firstHandle.texture)

  controller.destroy()
})

test('switching between image and video preserves image texture and destroys video handle', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const imageTexture: Texture = createFakeTexture(1920, 1080)
  const videoHandle: FakeRealtimeVideo = createFakeRealtimeVideo()
  const sprites: BackgroundSpriteLike[] = []

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: false,
    deps: {
      loadImageTexture: (): Promise<Texture> => Promise.resolve(imageTexture),
      createRealtimeVideo: (): Promise<RealtimeVideoHandle> => Promise.resolve(videoHandle),
      createSprite: (texture: Texture): BackgroundSpriteLike => {
        const created: BackgroundSpriteLike = createFakeSprite(texture)
        sprites.push(created)
        return created
      }
    }
  })

  await controller.setBackground('bg-img', 'mss://localhost/assets/backgrounds/bg.png')
  assert.equal(sprites[0]?.texture, imageTexture)

  await controller.setBackground('bg-vid', 'mss://localhost/assets/backgrounds/bg.mp4')
  assert.equal(imageTexture.destroyed, false)
  assert.equal(sprites[0]?.texture, videoHandle.texture)

  await controller.setBackground('bg-img-2', 'mss://localhost/assets/backgrounds/bg2.png')
  assert.equal(videoHandle.destroyedCount, 1)
  assert.equal(imageTexture.destroyed, false)
  assert.equal(sprites[0]?.texture, imageTexture)

  controller.destroy()
})

test('offline video forwards signal to renderAt(0) and destroys reader on initial render failure', async (): Promise<void> => {
  const app: Application = createFakeApp(1920, 1080)
  const texture: Texture = createFakeTexture(1920, 1080)
  let receivedSignal: AbortSignal | undefined
  let destroyed: boolean = false
  const reader: OfflineVideoFrameReader = {
    texture,
    async renderAt(_elapsedSec: number, signal?: AbortSignal): Promise<void> {
      receivedSignal = signal
      throw new Error('initial decode failed')
    },
    async destroy(): Promise<void> {
      destroyed = true
    }
  }

  const controller: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: createFakeLayer(),
    offlineMode: true,
    deps: {
      createOfflineVideo: (): Promise<OfflineVideoFrameReader> => Promise.resolve(reader),
      createSprite: (nextTexture: Texture): BackgroundSpriteLike => createFakeSprite(nextTexture)
    }
  })

  await assert.rejects(
    controller.setBackground('loop', 'mss://localhost/assets/backgrounds/loop.mp4'),
    /initial decode failed/
  )
  assert.ok(receivedSignal instanceof AbortSignal)
  assert.equal(destroyed, true)

  controller.destroy()
})
