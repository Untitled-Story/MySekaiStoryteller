import type { Application } from 'pixi.js'
import type {
  CameraEnvironment,
  CompatibilityIssue,
  EffectInstance,
  EffectPack,
  InstanceOptions,
  NatsumeRuntime
} from '@untitled-story/natsume'
import type { EffectAsset, EffectPlacement, ProjectAssets } from '@/project/assets'
import { describeError, logger } from '@/lib/logger'
import { projectAssetUrl } from '@/lib/projectAssetUrl'
import { readMsfx, type MsfxManifest } from './msfx'
import {
  createAlignBehavior,
  createOverlayBehavior,
  registerSekaiScripts,
  SEKAI_SORTING_LAYERS
} from './sekai'

type NatsumeModule = typeof import('@untitled-story/natsume')

// Where an effect is placed when neither the project nor the story says otherwise.
export const DEFAULT_EFFECT_PLACEMENT: EffectPlacement = {
  preset: 'face',
  scale: 1,
  offset: { x: 0, y: 0 }
}

// The stage height at which `pixelsPerUnit` is expressed.
export const REFERENCE_STAGE_HEIGHT: number = 1080

type LoadedEffect = {
  manifest: MsfxManifest
  pack: EffectPack
  placement: EffectPlacement | undefined
}

export type StageSize = {
  width: number
  height: number
}

export type HostPlacement = {
  pixelsPerUnit: number
  rootScale: number
  // The package's own scale and offset.
  scale: number
  offset: { x: number; y: number }
  // The project's default placement for the package, used where a story does not set its own.
  defaults: EffectPlacement
}

export type CreateEffectInstanceOptions = {
  seed: number
  stage: StageSize
}

export class StoryEffectPreloadError extends Error {
  readonly effectKey: string
  readonly effectName: string
  readonly reason: string
  readonly issues: readonly CompatibilityIssue[]
  readonly cause: unknown

  constructor(
    effectKey: string,
    asset: EffectAsset,
    cause: unknown,
    issues: readonly CompatibilityIssue[] = []
  ) {
    const reason: string =
      issues.length > 0
        ? issues
            .map((issue: CompatibilityIssue): string => `${issue.code}: ${issue.message}`)
            .join('; ')
        : cause instanceof Error
          ? cause.message
          : '特效加载失败'
    super(`特效加载失败: ${asset.name ?? effectKey}: ${reason}`)
    this.name = 'StoryEffectPreloadError'
    this.effectKey = effectKey
    this.effectName = asset.name ?? effectKey
    this.reason = reason
    this.issues = issues
    this.cause = cause
  }
}

/** The effect packages of one project, loaded for one Pixi application. */
export class StoryEffectLibrary {
  private constructor(
    private readonly natsume: NatsumeModule | null,
    private readonly runtime: NatsumeRuntime | null,
    private readonly effects: ReadonlyMap<string, LoadedEffect>,
    private readonly failures: ReadonlyMap<string, StoryEffectPreloadError>
  ) {}

  static empty(): StoryEffectLibrary {
    return new StoryEffectLibrary(null, null, new Map(), new Map())
  }

  static async load(
    app: Application,
    projectPath: string,
    assets: ProjectAssets
  ): Promise<StoryEffectLibrary> {
    const entries: [string, EffectAsset][] = Object.entries(assets.effects)
    if (entries.length === 0) return StoryEffectLibrary.empty()

    // Loaded on demand so that projects without effect packages never fetch the runtime.
    const natsume: NatsumeModule = await import('@untitled-story/natsume')
    if (app.renderer.name !== 'webgl') throw new Error('特效需要 WebGL 渲染器')
    const runtime: NatsumeRuntime = new natsume.NatsumeRuntime(
      app.renderer as ConstructorParameters<NatsumeModule['NatsumeRuntime']>[0]
    )
    registerSekaiScripts(runtime)

    const effects = new Map<string, LoadedEffect>()
    const failures = new Map<string, StoryEffectPreloadError>()
    const library = new StoryEffectLibrary(natsume, runtime, effects, failures)
    await Promise.all(
      entries.map(async ([key, asset]: [string, EffectAsset]): Promise<void> => {
        try {
          effects.set(key, await library.loadEffect(key, asset, projectPath, app))
        } catch (error: unknown) {
          const preloadError: StoryEffectPreloadError =
            error instanceof StoryEffectPreloadError
              ? error
              : new StoryEffectPreloadError(key, asset, error)
          failures.set(key, preloadError)
          logger.warn('story.effect_preload_failed', {
            effectKey: key,
            effectName: preloadError.effectName,
            error: describeError(preloadError)
          })
        }
      })
    )
    return library
  }

  has(key: string): boolean {
    return this.effects.has(key)
  }

  hostPlacement(key: string): HostPlacement {
    const { manifest, placement } = this.requireEffect(key)
    const { pixelsPerUnit, rootScale, scale, offset } = manifest.host
    return {
      pixelsPerUnit,
      rootScale,
      scale,
      offset,
      defaults: placement ?? DEFAULT_EFFECT_PLACEMENT
    }
  }

  async createInstance(
    key: string,
    { seed, stage }: CreateEffectInstanceOptions
  ): Promise<EffectInstance> {
    const { natsume, runtime } = this.requireRuntime()
    const { manifest, pack } = this.requireEffect(key)
    const instance: EffectInstance = await runtime.instantiate(
      pack,
      instanceOptions(natsume, manifest, pack, stage, seed)
    )
    if (manifest.host.overlay) instance.addBehavior(createOverlayBehavior)
    if (manifest.host.align.length > 0) {
      instance.addBehavior(createAlignBehavior(manifest.host.align))
    }
    return instance
  }

  /** Re-fits the display inputs of a live instance to a new stage size. */
  resizeInstance(instance: EffectInstance, stage: StageSize): void {
    const { natsume } = this.requireRuntime()
    instance.setCanvasEnvironment(natsume.screenCanvasEnvironment(stage.width, stage.height))
    instance.setCameraEnvironment(cameraEnvironment(stage))
  }

  destroy(): void {
    this.runtime?.destroy()
    for (const { pack } of this.effects.values()) pack.dispose()
  }

  private async loadEffect(
    key: string,
    asset: EffectAsset,
    projectPath: string,
    app: Application
  ): Promise<LoadedEffect> {
    const { natsume, runtime } = this.requireRuntime()
    let pack: EffectPack | null = null
    try {
      const response: Response = await fetch(projectAssetUrl(projectPath, asset.path))
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const { manifest, noap } = readMsfx(new Uint8Array(await response.arrayBuffer()))
      pack = await natsume.loadPack(noap)

      const report = runtime.checkCompatibility(
        pack,
        instanceOptions(natsume, manifest, pack, app.screen, 1)
      )
      if (!report.compatible) {
        throw new StoryEffectPreloadError(
          key,
          asset,
          null,
          report.issues.filter((issue: CompatibilityIssue): boolean => issue.severity === 'error')
        )
      }
      return { manifest, pack, placement: asset.placement }
    } catch (error: unknown) {
      pack?.dispose()
      throw error instanceof StoryEffectPreloadError
        ? error
        : new StoryEffectPreloadError(key, asset, error)
    }
  }

  private requireEffect(key: string): LoadedEffect {
    const effect: LoadedEffect | undefined = this.effects.get(key)
    if (effect) return effect
    const failure: StoryEffectPreloadError | undefined = this.failures.get(key)
    if (failure) throw failure
    throw new Error(`特效资源不存在: ${key}`)
  }

  private requireRuntime(): { natsume: NatsumeModule; runtime: NatsumeRuntime } {
    if (!this.natsume || !this.runtime) throw new Error('项目没有可用的特效资源')
    return { natsume: this.natsume, runtime: this.runtime }
  }
}

function cameraEnvironment(stage: StageSize): CameraEnvironment {
  return { targetDisplay: 0, width: stage.width, height: stage.height }
}

function instanceOptions(
  natsume: NatsumeModule,
  manifest: MsfxManifest,
  pack: EffectPack,
  stage: StageSize,
  seed: number
): InstanceOptions {
  return {
    ...(manifest.noap.entryId !== undefined ? { entryId: manifest.noap.entryId } : {}),
    seed,
    rootScale: manifest.host.rootScale,
    parentLayout: { width: stage.width, height: stage.height },
    particleEnvironment: natsume.screenParticleEnvironment({
      rigidbodyVelocities: natsume.stationaryRigidbodyVelocities(pack)
    }),
    canvasEnvironment: natsume.screenCanvasEnvironment(stage.width, stage.height),
    cameraEnvironment: cameraEnvironment(stage),
    renderEnvironment: {
      globalMipBias: 0,
      sortingLayers: { ...SEKAI_SORTING_LAYERS, ...manifest.host.sortingLayers }
    }
  }
}
