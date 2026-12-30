import { Application, RenderTexture } from 'pixi.js'
import type { ModelRegistry } from '@/modelRegistry/schema'
import type { BackgroundAsset, ProjectAssets } from '@/project/assets'
import { loadPlaybackFontFamily } from '@/settings/fonts'
import type { AppSettings } from '@/settings/types'
import {
  StoryAbortError,
  StoryDispatcher,
  createStoryRuntime,
  preloadStoryEffects,
  preloadStoryModels,
  destroyStoryRuntime,
  resolveBackgroundUrl,
  type ResolvedAsset,
  type StoryEffectLibrary,
  type StoryModelInstance,
  type StoryRuntime
} from '@/story'
import { destroyPixiApp } from '@/lib/destroyPixiApp'
import { logger } from '@/lib/logger'
import { isMobileRuntime } from '@/lib/platform'
import { ensureSekaiLive2DReady } from '@/lib/live2d'
import { isVideoBackgroundPath } from '@/lib/projectAssetMedia'
import { loadProjectTexture } from '@/lib/projectImageLoader'
import { suspendInteractivePixiTickers } from '@/lib/pixiTickerControl'
import type { SnippetData, StoryData } from '@/story/schema'
import {
  OfflineSpeechCoordinator,
  decodeProjectVoices,
  mixAudioEventsToBuffer
} from './audioTimeline'
import { buildTextMouthTrack } from '@/story/textLipSync'
import { estimateStoryDurationMs } from './durationEstimator'
import { probeFfmpegCapabilities } from './exportApi'
import { createFfmpegPipeline, type FfmpegPipeline } from './ffmpegBackend'
import { createOfflineVideoFrameReader } from './offlineBackgroundVideo'
import { computeStageFitLayout, splitSubStepDeltas, type StageFitLayout } from './presets'
import {
  createWebCodecsPipeline,
  isWebKitBrowser,
  probeWebCodecsSupport,
  type WebCodecsPipeline,
  type WebCodecsSupportStatus
} from './webCodecsBackend'
import type {
  ExportAudioEvent,
  FfmpegCapabilities,
  FinishExportResponse,
  VideoExportConfig,
  VideoExportProgress,
  VideoExportResult
} from './types'

export type RunVideoExportParams = {
  story: StoryData
  assets: ProjectAssets
  modelRegistry: ModelRegistry
  dataPath: string
  projectPath: string
  settings: AppSettings | null
  config: VideoExportConfig
  destinationPath: string
  signal?: AbortSignal
  onProgress?: (progress: VideoExportProgress) => void
}

type ExportPipeline = WebCodecsPipeline | FfmpegPipeline

type ModelUpdateTarget = {
  elapsedTime: number
  deltaTime: number
  parent: unknown
  visible: boolean
  internalModel?: {
    update?: (dt: number, now: number) => void
    motionManager?: {
      loadMotion?: (group: string, index: number) => Promise<unknown>
    }
  }
}

export class VideoExportEngineUnavailableError extends Error {
  readonly code: 'WEBCODECS_AND_FFMPEG_UNAVAILABLE' | 'FFMPEG_UNAVAILABLE' | 'WEBCODECS_UNAVAILABLE'

  constructor(
    code: 'WEBCODECS_AND_FFMPEG_UNAVAILABLE' | 'FFMPEG_UNAVAILABLE' | 'WEBCODECS_UNAVAILABLE',
    message: string
  ) {
    super(message)
    this.name = 'VideoExportEngineUnavailableError'
    this.code = code
  }
}

export async function runVideoExport(params: RunVideoExportParams): Promise<VideoExportResult> {
  const {
    story,
    assets,
    modelRegistry,
    dataPath,
    projectPath,
    settings,
    config,
    destinationPath,
    signal,
    onProgress
  } = params
  const exportStartPerf: number = performance.now()
  // Written to the frontend log so a slow stage can be found without a debugger.
  const markStage = (stage: string): void => {
    logger.info('export.stage', {
      stage,
      elapsedMs: Math.round(performance.now() - exportStartPerf)
    })
  }
  const mobileRuntime: boolean = isMobileRuntime()
  const referencedVoices: Set<string> = collectReferencedVoices(story)
  const hasAudioTrack: boolean = referencedVoices.size > 0

  throwIfAborted(signal)

  onProgress?.({
    phase: 'preparing',
    renderedFrames: 0,
    estimatedTotalFrames: Math.max(1, Math.round(config.fps)),
    virtualTimeMs: 0,
    elapsedMs: 0,
    renderElapsedMs: 0,
    fpsSpeed: 0,
    etaMs: null
  })
  // The dialog must be drawn before the heavy preparation below starts, or it looks frozen.
  await waitForPaint()
  markStage('preparing')

  // Select backend before allocating WebGL stage or preloading models
  const engineSelection: EngineSelectionResult = await selectExportEngine(
    config,
    hasAudioTrack,
    mobileRuntime
  )
  markStage('engineSelected')
  const resolvedEngine: 'webcodecs' | 'ffmpeg' = engineSelection.engine
  const probedFfmpegCaps: FfmpegCapabilities | null = engineSelection.ffmpegCaps
  const probedWebCodecsSupport: WebCodecsSupportStatus | null = engineSelection.webCodecsSupport

  const layout: StageFitLayout = computeStageFitLayout(config.width, config.height)
  const app: Application = new Application()
  const softwareWebGL: boolean = isSoftwareWebGLRenderer()
  const useAntialias: boolean = !softwareWebGL && config.width * config.height < 2560 * 1440
  const progressIntervalMs: number = softwareWebGL || mobileRuntime ? 400 : 100
  const uiYieldIntervalMs: number = softwareWebGL || mobileRuntime ? 250 : 64
  let runtime: StoryRuntime | null = null
  let speechCoordinator: OfflineSpeechCoordinator | null = null
  let preloadedModels: StoryModelInstance[] | null = null
  let effectLibrary: StoryEffectLibrary | null = null
  let pipeline: ExportPipeline | null = null
  let renderTarget: RenderTexture | null = null
  let yieldScheduler: BackgroundYieldScheduler | null = null
  let releaseWebLock: (() => void) | null = null
  let releaseWakeLock: (() => Promise<void>) | null = null
  let restoreTickers: (() => void) | null = null

  try {
    yieldScheduler = createBackgroundYieldScheduler()
    releaseWebLock = acquireExportWebLock()
    releaseWakeLock = await acquireScreenWakeLock()
    restoreTickers = suspendInteractivePixiTickers()

    await ensureSekaiLive2DReady(config.memorySizeMb)
    await app.init({
      width: layout.logicalWidth,
      height: layout.logicalHeight,
      resolution: layout.rendererResolution,
      autoDensity: false,
      antialias: useAntialias,
      preference: 'webgl',
      background: '#000000',
      backgroundAlpha: config.transparentAlpha ? 0 : 1
    })
    app.ticker.stop()
    app.ticker.autoStart = false
    markStage('rendererReady')
    await waitForPaint()

    // Keep canvas detached from document.body so the browser compositor does not create
    // a live TextureLayer or contend with WebGL rendering on Android DrawFn_DrawGL.
    app.canvas.style.width = `${layout.renderedWidth}px`
    app.canvas.style.height = `${layout.renderedHeight}px`

    throwIfAborted(signal)

    const [fontResult, voicesResult, modelsResult, effectsResult]: [
      PromiseSettledResult<string>,
      PromiseSettledResult<Map<string, AudioBuffer>>,
      PromiseSettledResult<StoryModelInstance[]>,
      PromiseSettledResult<StoryEffectLibrary>
    ] = await Promise.allSettled([
      loadPlaybackFontFamily(settings, dataPath),
      decodeProjectVoices(projectPath, assets, referencedVoices, signal),
      preloadStoryModels({
        app,
        dataPath,
        assets,
        modelRegistry,
        autoUpdate: false
      }),
      preloadStoryEffects({
        app,
        projectPath,
        assets
      })
    ])
    // Record fulfilled GPU/Pixi resources before checking errors so `finally` destroys them
    // cleanly if a sibling preload (such as voice fetch) rejected.
    if (modelsResult.status === 'fulfilled') {
      preloadedModels = modelsResult.value
    }
    if (effectsResult.status === 'fulfilled') {
      effectLibrary = effectsResult.value
    }
    if (fontResult.status === 'rejected') throw fontResult.reason
    if (voicesResult.status === 'rejected') throw voicesResult.reason
    if (modelsResult.status === 'rejected') throw modelsResult.reason
    if (effectsResult.status === 'rejected') throw effectsResult.reason

    markStage('assetsPreloaded')
    const fontFamily: string = fontResult.value
    const decodedVoices: Map<string, AudioBuffer> = voicesResult.value
    const models: StoryModelInstance[] = modelsResult.value

    throwIfAborted(signal)

    await Promise.all([
      preloadReferencedBackgrounds(story, projectPath, assets),
      preloadReferencedMotions(story, models)
    ])

    throwIfAborted(signal)

    const voiceDurationsMs: Map<string, number> = new Map<string, number>()
    for (const [voiceKey, buffer] of decodedVoices.entries()) {
      voiceDurationsMs.set(voiceKey, buffer.duration * 1000)
    }
    const estimatedDurationMs: number = estimateStoryDurationMs(
      story,
      voiceDurationsMs,
      (settings?.playback?.textLipSync ?? true)
        ? (content: string): number => buildTextMouthTrack(content).durationMs
        : undefined
    )
    const estimatedTotalFrames: number = Math.max(
      1,
      Math.ceil((estimatedDurationMs / 1000) * config.fps)
    )

    runtime = createStoryRuntime({
      app,
      dataPath,
      projectPath,
      assets,
      modelRegistry,
      models,
      effects: effectLibrary ?? undefined,
      fontFamily,
      offlineMode: true,
      createOfflineVideo: createOfflineVideoFrameReader,
      random: createMulberry32(0x1f2e3d4c),
      speakModel: (speakCtx) =>
        speechCoordinator ? speechCoordinator.speak(speakCtx) : Promise.resolve(),
      idleFloat: settings?.playback?.idleFloat ?? false,
      textLipSync: settings?.playback?.textLipSync ?? true
    })
    // Ownership transferred to runtime.
    preloadedModels = null
    effectLibrary = null

    const clock: StoryRuntime['clock'] = runtime.clock
    const scene: StoryRuntime['scene'] = runtime.scene
    speechCoordinator = new OfflineSpeechCoordinator(
      decodedVoices,
      (): number => clock.elapsedTimeMs
    )

    if (resolvedEngine === 'webcodecs') {
      const support: WebCodecsSupportStatus =
        probedWebCodecsSupport ?? (await probeWebCodecsSupport(config, hasAudioTrack))
      pipeline = await createWebCodecsPipeline({
        config,
        appCanvas: app.canvas,
        destinationPath,
        hasAudioTrack,
        support
      })
    } else {
      type PixiWebGlRendererLike = {
        gl?: WebGL2RenderingContext
        texture?: {
          getGlSource?: (source: unknown) => { texture?: WebGLTexture } | undefined
        }
        resetState?: () => void
      }
      const glRenderer: PixiWebGlRendererLike = app.renderer as unknown as PixiWebGlRendererLike
      const sharedGl: WebGL2RenderingContext | undefined =
        typeof WebGL2RenderingContext !== 'undefined' &&
        glRenderer.gl instanceof WebGL2RenderingContext
          ? glRenderer.gl
          : undefined
      const getGlSource: ((source: unknown) => { texture?: WebGLTexture } | undefined) | undefined =
        glRenderer.texture?.getGlSource
      const allowNv16: boolean = probedFfmpegCaps?.supportsNv16Input ?? true

      if (sharedGl && getGlSource) {
        const activeTarget: RenderTexture = RenderTexture.create({
          width: layout.logicalWidth,
          height: layout.logicalHeight,
          resolution: layout.rendererResolution,
          antialias: false
        })
        renderTarget = activeTarget
        pipeline = await createFfmpegPipeline({
          config,
          appCanvas: app.canvas,
          destinationPath,
          signal,
          allowNv16,
          sharedGl,
          getSourceTexture: (): WebGLTexture | null => {
            return getGlSource.call(glRenderer.texture, activeTarget.source)?.texture ?? null
          },
          resetRendererState: (): void => {
            glRenderer.resetState?.()
          },
          flipTextureY: false
        })
      } else {
        pipeline = await createFfmpegPipeline({
          config,
          appCanvas: app.canvas,
          destinationPath,
          signal,
          allowNv16
        })
      }
    }
    const usedEncoder: string | null = pipeline.selectedEncoder

    throwIfAborted(signal)

    const dispatcher: StoryDispatcher = new StoryDispatcher(runtime, { signal })
    let storyFinished: boolean = false
    let storyError: unknown = null
    const runPromise: Promise<void> = dispatcher
      .run(story)
      .then((): void => {
        storyFinished = true
      })
      .catch((error: unknown): void => {
        storyError = error
        storyFinished = true
      })

    const frameDurationMs: number = 1000 / config.fps
    const frameDurationSec: number = 1 / config.fps
    let renderedFrames: number = 0
    const renderStartPerf: number = performance.now()
    let lastProgressReportPerf: number = renderStartPerf
    let lastUiYieldPerf: number = renderStartPerf

    const subSteps: readonly number[] = splitSubStepDeltas(frameDurationMs)
    const attachedModels: readonly StoryModelInstance[] = Array.from(runtime.models.values())
    const isFinished = (): boolean => storyFinished
    const hasPendingTimeTasks = (): boolean =>
      clock.activeTaskCount > 0 || (speechCoordinator?.activeCount ?? 0) > 0
    const clearColor: [number, number, number, number] = config.transparentAlpha
      ? [0, 0, 0, 0]
      : [0, 0, 0, 1]
    const renderOptions: {
      container: Application['stage']
      target: RenderTexture
      clear: boolean
      clearColor: [number, number, number, number]
    } | null = renderTarget
      ? {
          container: app.stage,
          target: renderTarget,
          clear: true,
          clearColor
        }
      : null

    await settleDispatcher(hasPendingTimeTasks, isFinished, yieldScheduler, signal)
    await awaitReadyWithAbort(scene.waitForVisualEffectsReady(), signal)
    await scene.syncBackgroundFrame(signal)
    stepAttachedModels(attachedModels, 0)

    if (storyError) throw storyError

    // Render and push frames deterministically
    while (true) {
      throwIfAborted(signal)
      if (storyError) throw storyError

      await scene.syncBackgroundFrame(signal)
      if (renderOptions) {
        app.renderer.render(renderOptions)
      } else {
        app.renderer.render(app.stage)
      }
      if (pipeline.engineUsed === 'webcodecs') {
        await pipeline.pushFrame(renderedFrames / config.fps, frameDurationSec)
      } else {
        await pipeline.pushFrame()
      }
      renderedFrames += 1

      const nowPerf: number = performance.now()
      if (nowPerf - lastProgressReportPerf >= progressIntervalMs || storyFinished) {
        const renderElapsedMs: number = Math.max(1, nowPerf - renderStartPerf)
        const fpsSpeed: number = (renderedFrames * 1000) / renderElapsedMs
        const currentEstimatedTotal: number = Math.max(renderedFrames, estimatedTotalFrames)
        const remainingFrames: number = Math.max(0, currentEstimatedTotal - renderedFrames)
        const etaMs: number | null = fpsSpeed > 0.01 ? (remainingFrames / fpsSpeed) * 1000 : null

        onProgress?.({
          phase: 'rendering',
          renderedFrames,
          estimatedTotalFrames: currentEstimatedTotal,
          virtualTimeMs: clock.elapsedTimeMs,
          elapsedMs: nowPerf - exportStartPerf,
          renderElapsedMs,
          fpsSpeed,
          etaMs
        })
        lastProgressReportPerf = nowPerf
      }

      const interacting: boolean = yieldScheduler.isUserInteracting()
      const activeYieldIntervalMs: number = interacting ? 10 : uiYieldIntervalMs
      if (nowPerf - lastUiYieldPerf >= activeYieldIntervalMs) {
        if (interacting) {
          await yieldScheduler.yieldForFrame()
        } else {
          await yieldScheduler.yieldImmediate()
        }
        lastUiYieldPerf = performance.now()
      }

      if (storyFinished) {
        break
      }

      for (let s: number = 0; s < subSteps.length; s += 1) {
        const subMs: number = subSteps[s]
        throwIfAborted(signal)
        if (storyError) throw storyError

        const taskCompleted: boolean = clock.step(subMs)
        const speechCompleted: boolean = speechCoordinator.updateAt(clock.elapsedTimeMs)
        if (taskCompleted || speechCompleted || !hasPendingTimeTasks()) {
          await settleDispatcher(hasPendingTimeTasks, isFinished, yieldScheduler, signal)
          if (storyError) throw storyError
        }

        const vfxReady: Promise<void> | void = scene.waitForVisualEffectsReady()
        if (vfxReady) await awaitReadyWithAbort(vfxReady, signal)
        scene.stepVisualEffects(subMs)
        stepAttachedModels(attachedModels, subMs)
      }
    }

    await runPromise
    if (storyError) throw storyError

    const totalVideoDurationMs: number = Math.max(
      renderedFrames * frameDurationMs,
      clock.elapsedTimeMs
    )
    const audioEvents: readonly ExportAudioEvent[] =
      speechCoordinator.finalizeAll(totalVideoDurationMs)

    onProgress?.({
      phase: 'encodingAudio',
      renderedFrames,
      estimatedTotalFrames: renderedFrames,
      virtualTimeMs: totalVideoDurationMs,
      elapsedMs: performance.now() - exportStartPerf,
      renderElapsedMs: performance.now() - renderStartPerf,
      fpsSpeed: (renderedFrames * 1000) / Math.max(1, performance.now() - renderStartPerf),
      etaMs: null
    })
    markStage('renderFinished')
    await waitForPaint()
    throwIfAborted(signal)

    const mixedAudio: AudioBuffer | null = hasAudioTrack
      ? await mixAudioEventsToBuffer(audioEvents, decodedVoices, totalVideoDurationMs)
      : null

    throwIfAborted(signal)
    markStage('audioMixed')

    onProgress?.({
      phase: 'muxing',
      renderedFrames,
      estimatedTotalFrames: renderedFrames,
      virtualTimeMs: totalVideoDurationMs,
      elapsedMs: performance.now() - exportStartPerf,
      renderElapsedMs: performance.now() - renderStartPerf,
      fpsSpeed: (renderedFrames * 1000) / Math.max(1, performance.now() - renderStartPerf),
      etaMs: null
    })
    await waitForPaint()

    const finishResponse: FinishExportResponse = await pipeline.finalize(mixedAudio, {
      signal,
      onCommitting: (): void => {
        onProgress?.({
          phase: 'saving',
          renderedFrames,
          estimatedTotalFrames: renderedFrames,
          virtualTimeMs: totalVideoDurationMs,
          elapsedMs: performance.now() - exportStartPerf,
          renderElapsedMs: performance.now() - renderStartPerf,
          fpsSpeed: (renderedFrames * 1000) / Math.max(1, performance.now() - renderStartPerf),
          etaMs: null
        })
      }
    })
    pipeline = null
    markStage('finalized')

    onProgress?.({
      phase: 'completed',
      renderedFrames,
      estimatedTotalFrames: renderedFrames,
      virtualTimeMs: totalVideoDurationMs,
      elapsedMs: performance.now() - exportStartPerf,
      renderElapsedMs: performance.now() - renderStartPerf,
      fpsSpeed: (renderedFrames * 1000) / Math.max(1, performance.now() - renderStartPerf),
      etaMs: 0
    })

    return {
      outputPath: finishResponse.outputPath,
      fileSizeBytes: finishResponse.fileSizeBytes,
      totalFrames: renderedFrames,
      durationMs: totalVideoDurationMs,
      engineUsed: resolvedEngine,
      selectedEncoder: usedEncoder
    }
  } catch (error: unknown) {
    if (pipeline) {
      await pipeline.abort().catch((): void => undefined)
      pipeline = null
    }
    throw error
  } finally {
    if (speechCoordinator && runtime) {
      speechCoordinator.finalizeAll(runtime.clock.elapsedTimeMs)
      speechCoordinator = null
    }
    if (pipeline) {
      await pipeline.abort().catch((): void => undefined)
    }
    if (runtime) {
      destroyStoryRuntime(runtime)
    }
    if (preloadedModels) {
      for (const { model } of preloadedModels) {
        model.destroy({ children: true })
      }
      preloadedModels = null
    }
    if (effectLibrary) {
      effectLibrary.destroy()
      effectLibrary = null
    }
    if (renderTarget) {
      try {
        renderTarget.destroy(true)
      } catch {
        // Ignore cleanup errors if render target destroy fails
      }
    }
    try {
      destroyPixiApp(app)
    } catch {
      // Ignore cleanup errors if init failed partway
    }
    yieldScheduler?.dispose()
    releaseWebLock?.()
    restoreTickers?.()
    await releaseWakeLock?.()
  }
}

type EngineSelectionResult = {
  engine: 'webcodecs' | 'ffmpeg'
  ffmpegCaps: FfmpegCapabilities | null
  webCodecsSupport: WebCodecsSupportStatus | null
}

export function ffmpegSupportsConfig(
  caps: FfmpegCapabilities,
  config: VideoExportConfig,
  hasAudioTrack: boolean
): boolean {
  if (!caps.available) return false

  const hasHw = (name: string): boolean => caps.hardwareEncoders.includes(name)
  const hasSw = (name: string): boolean => caps.softwareEncoders.includes(name)

  let videoSupported: boolean = false
  if (config.transparentAlpha) {
    if (config.videoCodec === 'prores') {
      videoSupported = hasHw('prores_videotoolbox') || hasSw('prores_ks')
    } else if (config.videoCodec === 'vp9') {
      videoSupported = hasSw('libvpx-vp9')
    }
  } else {
    const candidatesByCodec: Record<
      VideoExportConfig['videoCodec'],
      { hw: readonly string[]; sw: readonly string[] }
    > = {
      hevc: {
        hw: ['hevc_videotoolbox', 'hevc_nvenc', 'hevc_qsv', 'hevc_amf', 'hevc_vaapi'],
        sw: ['libx265']
      },
      h264: {
        hw: ['h264_videotoolbox', 'h264_nvenc', 'h264_qsv', 'h264_amf', 'h264_vaapi'],
        sw: ['libx264']
      },
      vp9: { hw: [], sw: ['libvpx-vp9'] },
      av1: {
        hw: ['av1_nvenc', 'av1_qsv', 'av1_amf'],
        sw: ['libsvtav1', 'libaom-av1']
      },
      prores: {
        hw: ['prores_videotoolbox'],
        sw: ['prores_ks']
      }
    }
    const candidates: { hw: readonly string[]; sw: readonly string[] } =
      candidatesByCodec[config.videoCodec]
    const hasCrf: boolean = !config.hardwareAccel && config.videoCodec !== 'prores'
    if (candidates.sw.some(hasSw)) {
      videoSupported = true
    } else if (hasCrf) {
      videoSupported = candidates.hw.some(
        (name: string): boolean => name.endsWith('_nvenc') && hasHw(name)
      )
    } else {
      videoSupported = candidates.hw.some(hasHw)
    }
  }

  if (!videoSupported) return false

  if (hasAudioTrack) {
    if (config.container === 'webm' || config.audioCodec === 'opus') {
      return hasSw('libopus')
    }
    if (config.audioCodec === 'aac') {
      return hasSw('aac')
    }
  }

  return true
}

async function selectExportEngine(
  config: VideoExportConfig,
  hasAudioTrack: boolean,
  mobileRuntime: boolean
): Promise<EngineSelectionResult> {
  const requiresFfmpegOnly: boolean = config.videoCodec === 'prores'

  if (config.engineMode === 'ffmpeg') {
    if (mobileRuntime) {
      throw new VideoExportEngineUnavailableError(
        'FFMPEG_UNAVAILABLE',
        'FFmpeg backend is only available on desktop'
      )
    }
    const caps: FfmpegCapabilities = await probeFfmpegCapabilities(config.ffmpegPath)
    if (!caps.available) {
      throw new VideoExportEngineUnavailableError(
        'FFMPEG_UNAVAILABLE',
        'No usable FFmpeg executable found'
      )
    }
    return { engine: 'ffmpeg', ffmpegCaps: caps, webCodecsSupport: null }
  }

  const webCodecsStatus: WebCodecsSupportStatus = requiresFfmpegOnly
    ? {
        supported: false,
        reason: 'Codec requires FFmpeg',
        hardwareAcceleration: 'no-preference'
      }
    : await probeWebCodecsSupport(config, hasAudioTrack)

  if (config.engineMode === 'webcodecs') {
    if (!webCodecsStatus.supported) {
      throw new VideoExportEngineUnavailableError(
        'WEBCODECS_UNAVAILABLE',
        webCodecsStatus.reason ?? 'WebCodecs does not support the selected export settings'
      )
    }
    return { engine: 'webcodecs', ffmpegCaps: null, webCodecsSupport: webCodecsStatus }
  }

  // On desktop WebKit (macOS WKWebView), WebCodecs HEVC/H.264 suffers severe throughput limits at 4K;
  // prefer the native FFmpeg pipeline when it actually supports the selected export configuration.
  if (!mobileRuntime && isWebKitBrowser()) {
    const caps: FfmpegCapabilities = await probeFfmpegCapabilities(config.ffmpegPath)
    if (ffmpegSupportsConfig(caps, config, hasAudioTrack)) {
      return { engine: 'ffmpeg', ffmpegCaps: caps, webCodecsSupport: webCodecsStatus }
    }
  }

  // 'auto': prefer WebCodecs zero-readback GPU encoding first on non-WebKit platforms
  if (webCodecsStatus.supported) {
    return { engine: 'webcodecs', ffmpegCaps: null, webCodecsSupport: webCodecsStatus }
  }

  if (!mobileRuntime) {
    const caps: FfmpegCapabilities = await probeFfmpegCapabilities(config.ffmpegPath)
    if (ffmpegSupportsConfig(caps, config, hasAudioTrack)) {
      return { engine: 'ffmpeg', ffmpegCaps: caps, webCodecsSupport: null }
    }
  }

  throw new VideoExportEngineUnavailableError(
    'WEBCODECS_AND_FFMPEG_UNAVAILABLE',
    webCodecsStatus.reason ?? 'Neither WebCodecs nor FFmpeg supports the selected export settings'
  )
}

function collectReferencedVoices(story: StoryData): Set<string> {
  const voices: Set<string> = new Set<string>()
  const walk = (snippets: readonly SnippetData[]): void => {
    for (const snippet of snippets) {
      if (snippet.type === 'Parallel') {
        walk(snippet.snippets)
      } else if (snippet.type === 'Talk' && snippet.data.voice) {
        voices.add(snippet.data.voice)
      }
    }
  }
  walk(story.snippets)
  return voices
}

async function preloadReferencedBackgrounds(
  story: StoryData,
  projectPath: string,
  assets: ProjectAssets
): Promise<void> {
  const bgKeys: Set<string> = new Set<string>()
  const walk = (snippets: readonly SnippetData[]): void => {
    for (const snippet of snippets) {
      if (snippet.type === 'Parallel') {
        walk(snippet.snippets)
      } else if (snippet.type === 'ChangeBackground') {
        bgKeys.add(snippet.data.background)
      }
    }
  }
  walk(story.snippets)

  await Promise.all(
    [...bgKeys].map(async (key: string): Promise<void> => {
      if (!assets.backgrounds[key]) return
      const resolved: ResolvedAsset<BackgroundAsset> = resolveBackgroundUrl(
        projectPath,
        assets,
        key
      )
      if (isVideoBackgroundPath(resolved.url)) return
      await loadProjectTexture(resolved.url)
    })
  )
}

async function preloadReferencedMotions(
  story: StoryData,
  models: readonly StoryModelInstance[]
): Promise<void> {
  const byModel: Map<string, Set<string>> = new Map<string, Set<string>>()
  const record = (modelKey: string, motion?: string, facial?: string): void => {
    let groups: Set<string> | undefined = byModel.get(modelKey)
    if (!groups) {
      groups = new Set<string>()
      byModel.set(modelKey, groups)
    }
    if (motion) groups.add(motion)
    if (facial) groups.add(facial)
  }

  const walk = (snippets: readonly SnippetData[]): void => {
    for (const snippet of snippets) {
      if (snippet.type === 'Parallel') {
        walk(snippet.snippets)
      } else if (snippet.type === 'LayoutAppear' || snippet.type === 'Motion') {
        record(snippet.data.model, snippet.data.motion, snippet.data.facial)
      }
    }
  }
  walk(story.snippets)

  const tasks: Promise<unknown>[] = []
  for (const instance of models) {
    const groups: Set<string> | undefined = byModel.get(instance.key)
    if (!groups) continue
    const target = instance.model as unknown as ModelUpdateTarget
    const loader = target.internalModel?.motionManager?.loadMotion
    if (!loader) continue
    for (const group of groups) {
      tasks.push(
        loader.call(target.internalModel?.motionManager, group, 0).catch((): void => undefined)
      )
    }
  }
  await Promise.all(tasks)
}

async function settleDispatcher(
  hasPendingTimeTasks: () => boolean,
  isFinished: () => boolean,
  yieldScheduler: BackgroundYieldScheduler,
  signal?: AbortSignal
): Promise<void> {
  await flushMicrotasks(2)
  let zeroTaskYields: number = 0
  while (!isFinished() && !hasPendingTimeTasks() && zeroTaskYields < 5000) {
    throwIfAborted(signal)
    if (zeroTaskYields < 4) {
      await yieldScheduler.yieldImmediate()
    } else {
      await yieldScheduler.yieldShort()
    }
    zeroTaskYields += 1
    await flushMicrotasks(4)
  }
}

/**
 * Resolves after the browser has had a chance to draw what was just reported: two animation frames, or a
 * timer if frames are throttled. Without it the progress state is set but never painted, because the
 * preparation that follows keeps the main thread busy.
 */
function waitForPaint(): Promise<void> {
  return new Promise<void>((resolve: () => void): void => {
    let settled: boolean = false
    const timer: number = window.setTimeout((): void => finish(), 120)
    const finish = (): void => {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      resolve()
    }
    requestAnimationFrame((): void => {
      requestAnimationFrame(finish)
    })
  })
}

async function flushMicrotasks(rounds: number): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve()
  }
}

type BackgroundYieldScheduler = {
  yieldImmediate: () => Promise<void>
  yieldShort: () => Promise<void>
  yieldForFrame: () => Promise<void>
  isUserInteracting: () => boolean
  dispose: () => void
}

const USER_INTERACTION_COOLDOWN_MS: number = 250
const USER_INTERACTION_RAF_TIMEOUT_MS: number = 32

/**
 * Yields to the browser event loop without falling into main-thread `setTimeout`
 * 1 Hz background clamping when the window is unfocused or occluded.
 * During active foreground user input (scrolling / clicks), briefly yields via
 * `requestAnimationFrame` so UI scrolling stays smooth without slowing unattended exports.
 */
function createBackgroundYieldScheduler(): BackgroundYieldScheduler {
  const channel: MessageChannel | null =
    typeof MessageChannel !== 'undefined' ? new MessageChannel() : null

  let worker: Worker | null = null
  let workerUrl: string | null = null
  let pendingWorkerResolve: (() => void) | null = null
  let lastUserInputPerf: number = -Infinity

  const markUserInteraction = (): void => {
    lastUserInputPerf = performance.now()
  }
  const interactionEvents: readonly string[] = [
    'wheel',
    'scroll',
    'pointerdown',
    'touchstart',
    'touchmove'
  ]
  if (typeof window !== 'undefined') {
    for (const eventName of interactionEvents) {
      window.addEventListener(eventName, markUserInteraction, { passive: true, capture: true })
    }
  }

  if (typeof Worker !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
    try {
      const script: Blob = new Blob(['self.onmessage=()=>setTimeout(()=>self.postMessage(0),2)'], {
        type: 'text/javascript'
      })
      workerUrl = URL.createObjectURL(script)
      worker = new Worker(workerUrl)
      worker.onmessage = (): void => {
        const resolve = pendingWorkerResolve
        pendingWorkerResolve = null
        resolve?.()
      }
      worker.onerror = (): void => {
        worker?.terminate()
        worker = null
        const resolve: (() => void) | null = pendingWorkerResolve
        pendingWorkerResolve = null
        resolve?.()
      }
    } catch {
      if (workerUrl) {
        URL.revokeObjectURL(workerUrl)
        workerUrl = null
      }
      worker = null
    }
  }

  const yieldImmediate = (): Promise<void> => {
    if (channel) {
      return new Promise<void>((resolve: () => void): void => {
        channel.port1.onmessage = (): void => {
          resolve()
        }
        channel.port2.postMessage(null)
      })
    }
    return new Promise<void>((resolve: () => void): void => {
      setTimeout(resolve, 0)
    })
  }

  const yieldShort = (): Promise<void> => {
    if (worker) {
      return new Promise<void>((resolve: () => void): void => {
        pendingWorkerResolve = resolve
        worker?.postMessage(0)
      })
    }
    return yieldImmediate()
  }

  const isUserInteracting = (): boolean =>
    typeof document !== 'undefined' &&
    !document.hidden &&
    performance.now() - lastUserInputPerf < USER_INTERACTION_COOLDOWN_MS

  const yieldForFrame = (): Promise<void> => {
    if (typeof requestAnimationFrame !== 'function') {
      return yieldImmediate()
    }
    return new Promise<void>((resolve: () => void): void => {
      let settled: boolean = false
      const done = (): void => {
        if (settled) return
        settled = true
        window.clearTimeout(fallbackTimer)
        window.cancelAnimationFrame(rafId)
        resolve()
      }
      const rafId: number = window.requestAnimationFrame(done)
      // Safety fallback in case the window hides or stops painting mid-interaction.
      const fallbackTimer: number = window.setTimeout(done, USER_INTERACTION_RAF_TIMEOUT_MS)
    })
  }

  const dispose = (): void => {
    if (typeof window !== 'undefined') {
      for (const eventName of interactionEvents) {
        window.removeEventListener(eventName, markUserInteraction, true)
      }
    }
    if (pendingWorkerResolve) {
      const resolve: () => void = pendingWorkerResolve
      pendingWorkerResolve = null
      resolve()
    }
    if (worker) {
      worker.terminate()
      worker = null
    }
    if (workerUrl) {
      URL.revokeObjectURL(workerUrl)
      workerUrl = null
    }
    if (channel) {
      channel.port1.onmessage = null
      channel.port1.close()
      channel.port2.close()
    }
  }

  return { yieldImmediate, yieldShort, yieldForFrame, isUserInteracting, dispose }
}

/**
 * Holds a Web Lock while exporting so Chromium/WebKit avoid freezing or discarding
 * the webview when the window is unfocused.
 */
function acquireExportWebLock(): () => void {
  if (typeof navigator === 'undefined') {
    return (): void => undefined
  }
  const locksApi = (
    navigator as Navigator & {
      locks?: {
        request: (name: string, callback: () => Promise<void>) => Promise<void>
      }
    }
  ).locks
  if (!locksApi) {
    return (): void => undefined
  }

  let releaseLock: (() => void) | null = null
  let releasedEarly: boolean = false
  const holdPromise: Promise<void> = new Promise<void>((resolve: () => void): void => {
    releaseLock = resolve
  })

  void locksApi
    .request('mss-video-export-active', (): Promise<void> => {
      if (releasedEarly) {
        return Promise.resolve()
      }
      return holdPromise
    })
    .catch((): void => undefined)

  return (): void => {
    releasedEarly = true
    releaseLock?.()
    releaseLock = null
  }
}

function stepAttachedModels(instances: readonly StoryModelInstance[], deltaMs: number): void {
  for (let i: number = 0; i < instances.length; i += 1) {
    const model = instances[i].model as unknown as ModelUpdateTarget
    if (!model.parent || !model.visible || !model.internalModel?.update) continue
    model.elapsedTime += deltaMs
    model.deltaTime = 0
    model.internalModel.update(deltaMs, model.elapsedTime)
  }
}

function createMulberry32(seed: number): () => number {
  let state: number = seed >>> 0
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t: number = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new StoryAbortError('Video export aborted')
  }
}

function awaitReadyWithAbort(ready: Promise<void> | void, signal?: AbortSignal): Promise<void> {
  if (!ready) {
    return signal?.aborted
      ? Promise.reject(new StoryAbortError('Video export aborted'))
      : Promise.resolve()
  }
  if (!signal) return ready
  if (signal.aborted) {
    return Promise.reject(new StoryAbortError('Video export aborted'))
  }
  return new Promise<void>((resolve: () => void, reject: (reason?: unknown) => void): void => {
    const handleAbort = (): void => {
      reject(new StoryAbortError('Video export aborted'))
    }
    signal.addEventListener('abort', handleAbort, { once: true })
    ready.then(
      (): void => {
        signal.removeEventListener('abort', handleAbort)
        resolve()
      },
      (error: unknown): void => {
        signal.removeEventListener('abort', handleAbort)
        reject(error)
      }
    )
  })
}

async function acquireScreenWakeLock(): Promise<() => Promise<void>> {
  if (typeof navigator === 'undefined') {
    return async (): Promise<void> => undefined
  }
  const wakeLockApi = (
    navigator as Navigator & {
      wakeLock?: {
        request: (type: 'screen') => Promise<{ release: () => Promise<void> }>
      }
    }
  ).wakeLock
  if (!wakeLockApi) {
    return async (): Promise<void> => undefined
  }
  try {
    const sentinel = await wakeLockApi.request('screen')
    return async (): Promise<void> => {
      await sentinel.release().catch((): void => undefined)
    }
  } catch {
    return async (): Promise<void> => undefined
  }
}

const SOFTWARE_RENDERER_PATTERN: RegExp =
  /swiftshader|llvmpipe|softpipe|microsoft basic render|software/i

let cachedIsSoftwareWebGL: boolean | null = null

function isSoftwareWebGLRenderer(): boolean {
  if (cachedIsSoftwareWebGL !== null) {
    return cachedIsSoftwareWebGL
  }
  if (typeof document === 'undefined') {
    cachedIsSoftwareWebGL = false
    return false
  }

  let detected: boolean = false
  try {
    const canvas: HTMLCanvasElement = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    const gl: WebGLRenderingContext | WebGL2RenderingContext | null =
      (canvas.getContext('webgl2', {
        failIfMajorPerformanceCaveat: false
      }) as WebGL2RenderingContext | null) ??
      (canvas.getContext('webgl', {
        failIfMajorPerformanceCaveat: false
      }) as WebGLRenderingContext | null)

    if (gl) {
      const debugExt: { UNMASKED_RENDERER_WEBGL: number } | null = gl.getExtension(
        'WEBGL_debug_renderer_info'
      ) as { UNMASKED_RENDERER_WEBGL: number } | null
      const unmaskedRenderer: unknown = debugExt
        ? gl.getParameter(debugExt.UNMASKED_RENDERER_WEBGL)
        : null
      const renderer: unknown = unmaskedRenderer ?? gl.getParameter(gl.RENDERER)
      if (typeof renderer === 'string' && SOFTWARE_RENDERER_PATTERN.test(renderer)) {
        detected = true
      }
      const loseExt: { loseContext: () => void } | null = gl.getExtension('WEBGL_lose_context') as {
        loseContext: () => void
      } | null
      loseExt?.loseContext()
    }
    canvas.width = 0
    canvas.height = 0
  } catch {
    detected = false
  }

  cachedIsSoftwareWebGL = detected
  return detected
}
