import { AlphaFilter, Container, Matrix } from 'pixi.js'
import type { Application, Filter } from 'pixi.js'
import type { EffectInstance } from '@untitled-story/natsume'
import { describeError, logger } from '@/lib/logger'
import type { NatsumeEffectData } from '@/story/schema'
import type {
  StoryVisualEffect,
  StoryVisualEffectContext,
  StoryVisualEffectTarget
} from '@/story/vfx/types'
import { modelAnchorLocalPoint } from './modelAnchor'
import { NATSUME_PLACEMENT_PRESETS, type PlacementPreset } from './placementPresets'
import {
  REFERENCE_STAGE_HEIGHT,
  type HostPlacement,
  type StageSize,
  type StoryEffectLibrary
} from './library'

// Pixi frame deltas are in 1/60 s ticks.
const SECONDS_PER_FRAME_UNIT: number = 1 / 60
// Natsume drops anything above 0.25 s; stay well below that so a resume after a pause is not a jump.
const MAX_STEP_SECONDS: number = 0.05
// The `normalScale` that effect positions are authored against. Positions follow the model's scale
// relative to it, as they do in the game where the effect is a child of the scaled model node.
const MODEL_REFERENCE_NORMAL_SCALE: number = 2.1

class NatsumeVisualEffect implements StoryVisualEffect {
  enabled: boolean = false
  // What the manager attaches. On a model it is an empty marker that carries the placement, because
  // the model is filtered (fades) and a filter would clip the effect to the model's bounds.
  readonly container: Container = new Container()
  readonly ready: Promise<void>

  // Holds the effect. On a model it lives in the effects layer and follows the marker.
  private readonly visual: Container
  private readonly markerMatrix: Matrix = new Matrix()
  private progress: number = 1

  private instance: EffectInstance | null = null
  private baseMatrix: Float32Array | null = null
  private destroyed: boolean = false
  private laidOutUnit: number = 0
  // Measured before the effect is attached to the model.
  private readonly modelAnchor: { x: number; y: number } | null
  private readonly preset: PlacementPreset

  constructor(
    private readonly app: Application,
    private readonly target: StoryVisualEffectTarget,
    private readonly library: StoryEffectLibrary,
    private readonly config: NatsumeEffectData,
    effectsLayer: Container
  ) {
    this.preset =
      NATSUME_PLACEMENT_PRESETS[
        config.preset ?? library.hostPlacement(config.asset).defaults.preset
      ]
    const model = target.model?.model
    this.modelAnchor =
      target.type === 'Model' && model ? modelAnchorLocalPoint(model, this.preset.anchor) : null
    if (target.type === 'Model' || target.type === 'Stage') {
      this.visual = new Container()
      effectsLayer.addChild(this.visual)
    } else {
      this.visual = this.container
    }
    this.app.renderer.on('resize', this.handleResize)
    this.layout()
    this.ready = this.start()
  }

  setProgress(progress: number): void {
    this.progress = progress
    this.syncVisual()
  }

  update(delta: number): void {
    // A model target can be rescaled after the effect started.
    if (this.localUnit() !== this.laidOutUnit) this.layout()
    this.syncVisual()
    this.instance?.update(Math.min(delta * SECONDS_PER_FRAME_UNIT, MAX_STEP_SECONDS))
  }

  destroyEffect(): void {
    if (this.destroyed) return
    this.destroyed = true
    this.app.renderer.off('resize', this.handleResize)
    this.instance?.destroy()
    this.instance = null
    this.visual.destroy({ children: true })
    if (this.visual !== this.container) this.container.destroy({ children: true })
  }

  private async start(): Promise<void> {
    try {
      const instance: EffectInstance = await this.library.createInstance(this.config.asset, {
        seed: this.config.seed,
        stage: this.stageSize()
      })
      if (this.destroyed) {
        instance.destroy()
        return
      }
      this.instance = instance
      this.library.resizeInstance(instance, this.stageSize())
      this.baseMatrix = instance.displayMatrix
      this.visual.addChild(instance.container)
      this.layout()
      instance.play()
      // Some systems do not start by themselves; the game starts them from scripts.
      for (const system of instance.particleSystems) {
        if (!system.timelineControlled)
          instance.playParticleSystem(system.id, { withChildren: false })
      }
    } catch (error: unknown) {
      if (this.destroyed) return
      console.error('Natsume effect failed', error)
      logger.error('story.natsume_effect_failed', {
        effect: this.config.asset,
        error: describeError(error)
      })
      throw error
    }
  }

  // Keeps the effect where its marker is on the model, and as visible as the model is. The effects
  // layer is not transformed, so the marker's global transform is the effect's local one.
  private syncVisual(): void {
    if (this.target.type === 'Screen') {
      this.visual.alpha = this.progress
      return
    }
    if (this.target.type === 'Stage') {
      this.visual.position.copyFrom(this.container.position)
      this.visual.visible = this.container.parent === this.target.container
      this.visual.alpha = this.progress
      return
    }
    const model: Container = this.target.container
    this.visual.visible = this.container.parent === model && model.parent !== null && model.visible
    if (!this.visual.visible) return
    const modelFilter: Filter | undefined = (
      Array.isArray(model.filters) ? model.filters : []
    ).find((filter: Filter): boolean => filter instanceof AlphaFilter)
    const fade: number = modelFilter instanceof AlphaFilter ? modelFilter.alpha : 1
    this.visual.alpha = this.progress * model.alpha * fade
    this.visual.setFromMatrix(this.container.getGlobalTransform(this.markerMatrix))
  }

  private readonly handleResize = (): void => {
    this.layout()
    if (this.instance) this.library.resizeInstance(this.instance, this.stageSize())
  }

  private stageSize(): StageSize {
    return { width: this.app.screen.width, height: this.app.screen.height }
  }

  // The model's scale on the stage; 1 for stage and screen targets.
  private modelScale(): number {
    if (this.target.type !== 'Model') return 1
    const { a, b } = this.target.container.worldTransform
    const scale: number = Math.hypot(a, b)
    return scale > 0 ? scale : 1
  }

  // Local container units per reference pixel. The stage is laid out against a 1080 px reference
  // height, and a model target additionally cancels the model's own scale.
  private localUnit(): number {
    return this.app.screen.height / REFERENCE_STAGE_HEIGHT / this.modelScale()
  }

  // How much larger the model is than the scale that positions are authored against.
  private positionRatio(): number {
    const model = this.target.model?.model
    if (this.target.type !== 'Model' || !model) return 1
    const reference: number =
      (this.app.screen.height / model.internalModel.originalHeight) * MODEL_REFERENCE_NORMAL_SCALE
    return reference > 0 ? this.modelScale() / reference : 1
  }

  // Where the effect's origin sits: the stage centre, or the preset's anchor on the model.
  private anchorPoint(): { x: number; y: number } {
    if (this.modelAnchor !== null) return this.modelAnchor
    return { x: this.app.screen.width / 2, y: this.app.screen.height / 2 }
  }

  private layout(): void {
    const placement: HostPlacement = this.library.hostPlacement(this.config.asset)
    const unit: number = this.localUnit()
    const ratio: number = this.positionRatio()
    this.laidOutUnit = unit
    const anchor: { x: number; y: number } = this.anchorPoint()
    // Presets only describe where an effect sits on a model.
    const preset: PlacementPreset | null = this.modelAnchor !== null ? this.preset : null
    const offsetX: number =
      placement.offset.x +
      (this.config.offset?.x ?? placement.defaults.offset.x) +
      (preset?.offset.x ?? 0)
    const offsetY: number =
      placement.offset.y +
      (this.config.offset?.y ?? placement.defaults.offset.y) +
      (preset?.offset.y ?? 0)
    this.container.position.set(
      anchor.x + offsetX * unit * ratio,
      anchor.y + offsetY * unit * ratio
    )
    this.syncVisual()
    if (!this.instance || !this.baseMatrix) return

    // Emitter positions follow the model's scale; particle sizes only do if the preset asks for it.
    const sizeRatio: number = preset?.sizeFollowsModel ? ratio : 1
    this.instance.setRootScale((placement.rootScale * ratio) / sizeRatio)

    // Scale the world-to-container mapping so that one unit is `pixelsPerUnit` reference pixels.
    const scale: number =
      placement.pixelsPerUnit *
      unit *
      placement.scale *
      (this.config.scale ?? placement.defaults.scale) *
      (preset?.scale ?? 1) *
      sizeRatio
    const matrix: Float32Array = this.baseMatrix.slice()
    for (let column = 0; column < 4; column++) {
      matrix[column * 4] = this.baseMatrix[column * 4]! * scale
      matrix[column * 4 + 1] = this.baseMatrix[column * 4 + 1]! * scale
    }
    this.instance.setDisplayMatrix(matrix)
  }
}

export function createNatsumeEffectFactory(
  library: StoryEffectLibrary
): (context: StoryVisualEffectContext, config: unknown) => StoryVisualEffect {
  return (context: StoryVisualEffectContext, config: unknown): StoryVisualEffect =>
    new NatsumeVisualEffect(
      context.app,
      context.target,
      library,
      config as NatsumeEffectData,
      context.pixi.layers.effects
    )
}
