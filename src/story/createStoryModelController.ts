import { AlphaFilter } from 'pixi.js'
import type { Application, Filter, Container } from 'pixi.js'
import { LayoutModes, MoveSpeed, Sides, type LayoutModeData, type PositionData } from './schema'
import type {
  StoryModelAppearOptions,
  StoryModelClearOptions,
  StoryModelDisplay,
  StoryModelInstance,
  StoryModelMoveOptions,
  StoryModelParameterAnimation,
  StoryModelParameterOptions,
  StoryMotionOptions
} from './types'
import type { StoryModelSceneState } from './state'

type PositionRel = {
  x: number
  y: number
}

type LinearAnimation = (animation: (progress: number) => void, timeMs: number) => Promise<void>

type WaitUntil = (whenFinish: () => boolean) => Promise<void>

export type StoryModelControllerOptions = {
  app: Application
  layer: Container
  models: Map<string, StoryModelInstance>
  alphaFilterResolution: number
  animateLinear: LinearAnimation
  delayMs: (timeMs: number) => Promise<void>
  waitUntil: WaitUntil
  isFastForwarding: () => boolean
  trackPendingAction: (task: Promise<void>) => void
  setLayoutHologram: (modelKey: string, enabled: boolean) => Promise<void>
  getModelOriginalHeight: (model: StoryModelDisplay) => number
  extendModelMotionManagers: (model: StoryModelDisplay) => void
  playModelLastFrame: (
    model: StoryModelDisplay,
    waitUntil: WaitUntil,
    motion?: string,
    facial?: string
  ) => Promise<void>
  applyModelLastFrame: (model: StoryModelDisplay, motion?: string, facial?: string) => Promise<void>
  applyAndWaitModelMotion: (
    model: StoryModelDisplay,
    waitUntil: WaitUntil,
    motion?: string,
    facial?: string
  ) => Promise<void>
  closeModelEyes: (
    model: StoryModelDisplay,
    timeMs: number,
    animateLinear: LinearAnimation
  ) => Promise<void>
  animateModelParameter: (
    model: StoryModelDisplay,
    parameter: StoryModelParameterAnimation,
    animateLinear: LinearAnimation
  ) => Promise<void>
  setModelParameter: (model: StoryModelDisplay, paramId: string, value: number) => void
  resetModelParameter: (model: StoryModelDisplay, paramId: string) => void
  resetModelParameters: (model: StoryModelDisplay) => void
  stopModelMotions: (model: StoryModelDisplay) => void
}

export type StoryModelController = {
  readonly layoutMode: LayoutModeData
  setLayoutMode(mode: LayoutModeData): void
  clearPositionedModelKeys(): void
  getModel(modelKey: string): StoryModelInstance
  prepareModel(instance: StoryModelInstance): void
  layoutModel(instance: StoryModelInstance): void
  relayout(previousStageSize: [number, number], nextStageSize: [number, number]): void
  restoreModelState(modelKey: string, state: StoryModelSceneState): Promise<void>
  resetForRestore(instance: StoryModelInstance): void
  resetModelParameter(modelKey: string, paramId: string): void
  showModel(options: StoryModelAppearOptions): Promise<void>
  clearModel(options: StoryModelClearOptions): Promise<void>
  moveModel(options: StoryModelMoveOptions): Promise<void>
  playMotion(options: StoryMotionOptions): Promise<void>
  setModelParameters(options: StoryModelParameterOptions): Promise<void>
}

const MODEL_SHOW_TIME_MS: number = 200
const MODEL_HIDE_TIME_MS: number = 50
const MOTION_START_DELAY_MS: number = 10

export function createStoryModelController(
  options: StoryModelControllerOptions
): StoryModelController {
  const {
    app,
    layer,
    models,
    alphaFilterResolution,
    animateLinear,
    delayMs,
    waitUntil,
    isFastForwarding,
    trackPendingAction,
    setLayoutHologram,
    getModelOriginalHeight,
    extendModelMotionManagers,
    playModelLastFrame,
    applyModelLastFrame,
    applyAndWaitModelMotion,
    closeModelEyes,
    animateModelParameter,
    setModelParameter,
    resetModelParameter,
    resetModelParameters,
    stopModelMotions
  } = options

  const positionedModelKeys = new Set<string>()
  let layoutMode: LayoutModeData = LayoutModes.Normal

  function getModel(modelKey: string): StoryModelInstance {
    const model = models.get(modelKey)
    if (!model) {
      throw new Error(`模型未预加载: ${modelKey}`)
    }
    return model
  }

  function attachModel(modelKey: string): StoryModelInstance {
    const instance = getModel(modelKey)
    const { model } = instance

    prepareModel(instance)

    if (model.parent !== layer) {
      model.removeFromParent()
      layer.addChild(model)
    }
    model.visible = true
    if (!positionedModelKeys.has(modelKey)) {
      setModelPositionRel(
        model,
        getStageSize(app),
        sideToPosition({ side: Sides.Center, offset: 0 }, layoutMode)
      )
      positionedModelKeys.add(modelKey)
    }

    return instance
  }

  function prepareModel(instance: StoryModelInstance): void {
    const { model } = instance
    extendModelMotionManagers(model)

    layoutModel(instance)
    ensureAlphaFilter(model, alphaFilterResolution)
  }

  function layoutModel(instance: StoryModelInstance): void {
    const { asset, model } = instance
    model.anchor.set(0.5, asset.anchor)
    model.scale.set(
      (app.screen.height / getModelOriginalHeight(model)) *
        (layoutMode === LayoutModes.Normal ? asset.normalScale : asset.smallScale)
    )
  }

  function relayout(previousStageSize: [number, number], nextStageSize: [number, number]): void {
    const [previousWidth, previousHeight] = previousStageSize
    const [nextWidth, nextHeight] = nextStageSize

    for (const instance of models.values()) {
      const { model } = instance
      if (model.parent !== layer && !positionedModelKeys.has(instance.key)) continue

      const relativeX: number = previousWidth > 0 ? model.position.x / previousWidth : 0.5
      const relativeY: number = previousHeight > 0 ? model.position.y / previousHeight - 0.3 : 0.5
      layoutModel(instance)
      model.position.set(nextWidth * relativeX, nextHeight * (relativeY + 0.3))
    }
  }

  async function restoreModelState(modelKey: string, state: StoryModelSceneState): Promise<void> {
    const instance: StoryModelInstance = getModel(modelKey)
    const { model } = instance
    prepareModel(instance)
    setModelPositionRel(model, getStageSize(app), sideToPosition(state.position, layoutMode))
    positionedModelKeys.add(modelKey)

    await applyModelLastFrame(
      model,
      state.lastFrame.motion ?? undefined,
      state.lastFrame.facial ?? undefined
    )
    for (const [paramId, value] of Object.entries(state.parameters)) {
      setModelParameter(model, paramId, value)
    }

    if (!state.visible) return

    attachModel(modelKey)
    setModelAlpha(model, alphaFilterResolution, 1)
    await setLayoutHologram(modelKey, state.hologram)
  }

  function resetForRestore(instance: StoryModelInstance): void {
    stopModelMotions(instance.model)
    resetModelParameters(instance.model)
    setModelAlpha(instance.model, alphaFilterResolution, 0)
    instance.model.visible = false
    instance.model.removeFromParent()
  }

  async function showModel(options: StoryModelAppearOptions): Promise<void> {
    const { model } = attachModel(options.modelKey)
    setModelPositionRel(model, getStageSize(app), sideToPosition(options.position, layoutMode))
    positionedModelKeys.add(options.modelKey)
    await setLayoutHologram(options.modelKey, options.hologram)

    if (isFastForwarding()) {
      await applyModelLastFrame(model, options.motion, options.facial)
      setModelAlpha(model, alphaFilterResolution, 1)
      return
    }

    await playModelLastFrame(model, waitUntil, options.motion, options.facial)

    const showTask: Promise<void> = showModelWithFade(
      model,
      MODEL_SHOW_TIME_MS,
      animateLinear,
      alphaFilterResolution
    )
    if (options.motion) {
      await closeModelEyes(model, 0, animateLinear)
    }

    trackPendingAction(
      delayMs(MOTION_START_DELAY_MS)
        .then((): Promise<void> => {
          return applyAndWaitModelMotion(model, waitUntil, options.motion, options.facial)
        })
        .catch((): void => undefined)
    )

    await showTask
  }

  async function clearModel(options: StoryModelClearOptions): Promise<void> {
    const { model } = getModel(options.modelKey)
    if (isFastForwarding()) {
      setModelAlpha(model, alphaFilterResolution, 0)
      await setLayoutHologram(options.modelKey, false)
      model.visible = false
      model.removeFromParent()
      return
    }
    await hideModelWithFade(model, MODEL_HIDE_TIME_MS, animateLinear, alphaFilterResolution)
    await setLayoutHologram(options.modelKey, false)
    model.visible = false
    model.removeFromParent()
  }

  async function moveModel(options: StoryModelMoveOptions): Promise<void> {
    const { model } = getModel(options.modelKey)
    const from: PositionRel = sideToPosition(options.from, layoutMode)
    const to: PositionRel = sideToPosition(options.to, layoutMode)
    positionedModelKeys.add(options.modelKey)
    if (isFastForwarding()) {
      setModelPositionRel(model, getStageSize(app), to)
      return
    }
    const moveTask: Promise<void> | null =
      (from.x === to.x && from.y === to.y) || options.moveSpeed === MoveSpeed.Immediate
        ? null
        : moveModelBetween(
            model,
            getStageSize(app),
            from,
            to,
            moveSpeedToMs(options.moveSpeed),
            animateLinear
          )

    if (!moveTask) {
      setModelPositionRel(model, getStageSize(app), to)
      return
    }

    await moveTask
  }

  async function playMotion(options: StoryMotionOptions): Promise<void> {
    const { model } = attachModel(options.modelKey)
    if (isFastForwarding()) {
      await applyModelLastFrame(model, options.motion, options.facial)
      return
    }
    await applyAndWaitModelMotion(model, waitUntil, options.motion, options.facial)
  }

  async function setModelParameters(options: StoryModelParameterOptions): Promise<void> {
    const { model } = getModel(options.modelKey)
    if (isFastForwarding()) {
      for (const param of options.params) {
        setModelParameter(model, param.paramId, param.end)
      }
      return
    }
    const tasks: Promise<void>[] = options.params.map(
      (param: StoryModelParameterAnimation): Promise<void> =>
        animateModelParameter(model, param, animateLinear)
    )

    await Promise.all(tasks)
  }

  return {
    get layoutMode(): LayoutModeData {
      return layoutMode
    },
    setLayoutMode(mode: LayoutModeData): void {
      layoutMode = mode
    },
    clearPositionedModelKeys(): void {
      positionedModelKeys.clear()
    },
    getModel,
    prepareModel,
    layoutModel,
    relayout,
    restoreModelState,
    resetForRestore,
    resetModelParameter(modelKey: string, paramId: string): void {
      resetModelParameter(getModel(modelKey).model, paramId)
    },
    showModel,
    clearModel,
    moveModel,
    playMotion,
    setModelParameters
  }
}

function getStageSize(app: Application): [number, number] {
  return [app.screen.width, app.screen.height]
}

function sideToPosition(position: PositionData, layoutMode: LayoutModeData): PositionRel {
  const positionMap: Record<LayoutModeData, Record<PositionData['side'], [number, number]>> = {
    [LayoutModes.Normal]: {
      Center: [0.5, 0.5],
      Left: [0.3, 0.5],
      Right: [0.7, 0.5]
    },
    [LayoutModes.Three]: {
      Center: [0.5, 0.5],
      Left: [0.25, 0.5],
      Right: [0.75, 0.5]
    }
  }

  const [x, y] = positionMap[layoutMode][position.side]
  return {
    x: x + position.offset / 1920,
    y
  }
}

function moveSpeedToMs(moveSpeed: MoveSpeed): number {
  return {
    [MoveSpeed.Slow]: 700,
    [MoveSpeed.Normal]: 500,
    [MoveSpeed.Fast]: 300,
    [MoveSpeed.Immediate]: 0
  }[moveSpeed]
}

function setModelPositionRel(
  model: StoryModelDisplay,
  [stageWidth, stageHeight]: [number, number],
  position: PositionRel
): void {
  model.position.set(stageWidth * position.x, stageHeight * (position.y + 0.3))
}

function moveModelBetween(
  model: StoryModelDisplay,
  stageSize: [number, number],
  from: PositionRel,
  to: PositionRel,
  timeMs: number,
  animateLinear: LinearAnimation
): Promise<void> {
  const absFrom: [number, number] = [stageSize[0] * from.x, stageSize[1] * (from.y + 0.3)]
  const absTo: [number, number] = [stageSize[0] * to.x, stageSize[1] * (to.y + 0.3)]

  return animateLinear((progress: number): void => {
    model.position.x = (absTo[0] - absFrom[0]) * progress + absFrom[0]
    model.position.y = (absTo[1] - absFrom[1]) * progress + absFrom[1]
  }, timeMs)
}

function showModelWithFade(
  model: StoryModelDisplay,
  timeMs: number,
  animateLinear: LinearAnimation,
  filterResolution: number
): Promise<void> {
  const alphaFilter: AlphaFilter = ensureAlphaFilter(model, filterResolution)
  model.visible = true
  return animateLinear((progress: number): void => {
    setAlphaFilterValue(alphaFilter, progress)
  }, timeMs)
}

function hideModelWithFade(
  model: StoryModelDisplay,
  timeMs: number,
  animateLinear: LinearAnimation,
  filterResolution: number
): Promise<void> {
  const alphaFilter: AlphaFilter = ensureAlphaFilter(model, filterResolution)
  return animateLinear((progress: number): void => {
    setAlphaFilterValue(alphaFilter, 1 - progress)
  }, timeMs)
}

function setModelAlpha(model: StoryModelDisplay, filterResolution: number, alpha: number): void {
  setAlphaFilterValue(ensureAlphaFilter(model, filterResolution), alpha)
}

function setAlphaFilterValue(filter: AlphaFilter, alpha: number): void {
  filter.alpha = alpha
  // Disabling AlphaFilter bypasses it (renders at full opacity), so only disable when fully opaque.
  filter.enabled = alpha < 0.9999
}

function ensureAlphaFilter(model: StoryModelDisplay, resolution: number): AlphaFilter {
  const filters: Filter[] = model.filters ? [...model.filters] : []
  const existing: AlphaFilter | undefined = filters.find(
    (filter: Filter): filter is AlphaFilter => filter instanceof AlphaFilter
  )
  if (existing) {
    const existingResolution: number =
      typeof existing.resolution === 'number' ? existing.resolution : 0
    if (resolution > existingResolution) {
      existing.resolution = resolution
    }
    return existing
  }

  const alphaFilter: AlphaFilter = new AlphaFilter({ alpha: 0 })
  alphaFilter.enabled = true
  alphaFilter.resolution = resolution
  model.filters = [alphaFilter, ...filters]

  return alphaFilter
}
