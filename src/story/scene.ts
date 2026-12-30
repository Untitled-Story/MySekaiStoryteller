import { AlphaFilter, Assets, Container, Graphics, Sprite, Text } from 'pixi.js'
import type { Application, Filter, Texture, Ticker } from 'pixi.js'
import type { BackgroundAsset, VoiceAsset } from '@/project/assets'
import type {
  ResolvedAsset,
  StoryDialogueOptions,
  StoryCreateLayerOptions,
  StoryApplyEffectOptions,
  StoryDisposeCallback,
  StoryFadeInOptions,
  StoryFadeOutOptions,
  StoryLayerName,
  StoryLayers,
  StoryModelAppearOptions,
  StoryModelClearOptions,
  StoryModelDisplay,
  StoryModelInstance,
  StoryModelMoveOptions,
  StoryModelParameterAnimation,
  StoryModelParameterOptions,
  StoryMotionOptions,
  StoryPixiAccessApi,
  StoryRemoveEffectOptions,
  StorySceneApi,
  StorySpeakHandler,
  StoryTelopOptions
} from './types'
import {
  Curves,
  type EffectTargetData,
  LayoutModes,
  MoveSpeed,
  Sides,
  type CurveData,
  type LayoutModeData,
  type PositionData
} from './schema'
import { playSekaiSound, type SekaiLive2DModel } from '@/lib/live2d'
import { StaticModelSprite } from '@/lib/staticModel'
import {
  createBackgroundMediaController,
  type BackgroundMediaController,
  type OfflineVideoFrameReader
} from './backgroundMedia'
import type { StoryPlaybackClock } from './playbackClock'
import {
  createBuiltinVisualEffectRegistry,
  StoryVisualEffectManager,
  type StoryVisualEffectRegistry,
  type StoryVisualEffectTarget
} from './vfx'
import { DEFAULT_PLAYBACK_FONT_FAMILY } from '@/settings/fonts'
import uiTelopUrl from '@/story/assets/ui/ui_telop.svg?url'
import uiTextBackgroundUrl from '@/story/assets/ui/ui_text_background.svg?url'
import uiTextUnderlineUrl from '@/story/assets/ui/ui_text_underline.svg?url'
import { createInitialStorySceneState } from './state'
import type { StoryModelSceneState, StorySceneState } from './state'
import { composeLive2DEyeMotion } from './composeLive2DEyeMotion'
import { RichDialogueText } from './RichDialogueText'
import { richTextPlainText } from './richTextMarkup'
import { driveMouth } from './mouthLayer'
import { startTextLipSync, type TextLipSync } from './textLipSync'
import {
  createAnalyserLevelReader,
  startVoiceLipSync,
  type VoiceLipSync,
  type VoiceModelLike
} from './voiceLipSync'

export type CreateStorySceneOptions = {
  app: Application
  clock: StoryPlaybackClock
  models: Map<string, StoryModelInstance>
  resolveBackgroundUrl(backgroundKey: string): ResolvedAsset<BackgroundAsset>
  resolveVoiceUrl(voiceKey: string): ResolvedAsset<VoiceAsset>
  visualEffects?: StoryVisualEffectRegistry
  fontFamily?: string
  offlineMode?: boolean
  createOfflineVideo?: (url: string, signal: AbortSignal) => Promise<OfflineVideoFrameReader>
  random?: () => number
  speakModel?: StorySpeakHandler
  /** Floats static portraits up and down. */
  idleFloat?: boolean
  /** Moves a model's mouth along with a line that has no voice. */
  textLipSync?: boolean
}

// Inside the presentation root: the fade covers the stage and the dialogue UI, and whole-screen effects are
// drawn above it only while a fade is up, so they can play on a black screen.
const FADE_OVERLAY_Z_INDEX: number = 35
const SCREEN_EFFECT_ABOVE_FADE_Z_INDEX: number = 40

const LAYER_Z_INDEX: Record<StoryLayerName, number> = {
  background: 0,
  models: 10,
  effects: 20,
  ui: 30,
  overlay: 40
}

const MODEL_SHOW_TIME_MS: number = 200
const MODEL_HIDE_TIME_MS: number = 50
const MOTION_START_DELAY_MS: number = 10
const MOTION_PRIORITY_FORCE: number = 3
const DIALOGUE_SHOW_TIME_MS: number = 200
const DIALOGUE_HIDE_TIME_MS: number = 200
const DIALOGUE_CHAR_TIME_MS: number = 70
const TELOP_SHOW_TIME_MS: number = 200
const TELOP_HOLD_TIME_MS: number = 2000
const TELOP_HIDE_TIME_MS: number = 200
const VOICE_VOLUME: number = 0.5
const LAYOUT_HOLOGRAM_EFFECT_PREFIX: string = '__layout-hologram:'
const MOTION_EYE_OPEN_PARAMS: readonly string[] = ['ParamEyeROpen', 'ParamEyeLOpen']
const MOTION_IGNORE_FACE_PARAMS: readonly string[] = [
  'ParamEyeballX',
  'ParamEyeballY',
  'ParamBrowRX',
  'ParamBrowRY',
  'ParamBrowRAngle',
  'ParamBrowRForm',
  'ParamBrowLX',
  'ParamBrowLY',
  'ParamBrowLAngle',
  'ParamBrowLForm',
  'ParamEyeRSmile',
  'ParamEyeRForm',
  'ParamEyeLSmile',
  'ParamEyeLForm',
  'ParamEyeSize',
  'ParamEyeTeary',
  'ParamTear',
  'ParamMouthForm',
  'ParamMouthOpenY',
  'ParamMouthForm2',
  'ParamTeeth',
  'ParamMouthScaleX',
  'ParamMouthScaleY',
  'ParamMouthPositionY',
  'ParamCheek',
  'ParamFaceShadow',
  'ParamSweatOn',
  'ParamSweatMove',
  'ParamCheekAngry'
]
const MOTION_IGNORE_FACE_AND_EYE_PARAMS: readonly string[] = [
  ...MOTION_EYE_OPEN_PARAMS,
  ...MOTION_IGNORE_FACE_PARAMS
]

type PositionRel = {
  x: number
  y: number
}

type DialogueUiState = {
  root: Container
  layoutWidth: number
  layoutHeight: number
  textBackgroundSprite: Sprite
  textUnderlineSprite: Sprite
  textSprite: RichDialogueText
  textSpeakerSprite: Text
  telopContainer: Container
  telopText: Text
  talkShown: boolean
  content: string
}

type ParallelMotionManagerLike = {
  startMotion(
    group: string,
    index: number,
    priority?: number,
    options?: {
      ignoreParamIds?: readonly string[]
      loop?: boolean
    }
  ): Promise<boolean>
  playMotionLastFrame(group: string, index: number): Promise<boolean>
  isFinished(): boolean
  stopAllMotions(): void
  update?(model: object, now: number): boolean
}

type Live2DCoreModelLike = {
  getParameterValueById?: (id: unknown) => number
  setParamFloat?: (id: string, value: number, weight?: number) => unknown
  setParameterValueById?: (id: unknown, value: number, weight?: number) => unknown
  addParameterValueById?: (id: unknown, value: number, weight?: number) => void
  getParameterCount?: () => number
  getParameterId?: (index: number) => unknown
  getParameterIndex?: (id: unknown) => number
  getParameterDefaultValue?: (index: number) => number | undefined
  parameters?: {
    ids: string[]
    values: Float32Array
    defaultValues: Float32Array
  }
}

type Live2DSettingsLike = {
  getEyeBlinkParameterCount?: () => number
  getEyeBlinkParameterId?: (index: number) => unknown
}

type Live2DEyeBlinkLike = {
  setEyeParams?: (value: number) => void
}

type Live2DInternalModelLike = {
  readonly width: number
  readonly height: number
  readonly originalHeight: number
  getIdSafe?: (id: string) => unknown
  readonly parallelMotionManager?: ParallelMotionManagerLike[]
  readonly coreModel?: Live2DCoreModelLike
  readonly settings?: Live2DSettingsLike
  readonly eyeBlink?: Live2DEyeBlinkLike
  /** The engine's own lip sync, which this story turns off. */
  lipSync?: boolean
  readonly motionManager?: VoiceModelLike['motionManager']
  extendParallelMotionManager?(managerCount: number): void
  on?(
    event: 'beforeMotionUpdate' | 'afterMotionUpdate' | 'beforeModelUpdate',
    listener: () => void
  ): unknown
}

type SpeakableSekaiLive2DModel = SekaiLive2DModel & {
  speak(
    sound: string,
    options?: {
      volume?: number
      onFinish?: () => void
      onError?: (error: Error) => void
    }
  ): Promise<boolean>
}

export function createStoryScene({
  app,
  clock,
  models,
  resolveBackgroundUrl,
  resolveVoiceUrl,
  visualEffects = createBuiltinVisualEffectRegistry(),
  fontFamily = DEFAULT_PLAYBACK_FONT_FAMILY,
  offlineMode = false,
  createOfflineVideo,
  random,
  speakModel,
  idleFloat = false,
  textLipSync = true
}: CreateStorySceneOptions): StorySceneApi {
  app.stage.sortableChildren = true
  const alphaFilterResolution: number = Math.max(1, app.renderer.resolution)

  const layers: StoryLayers = {
    background: createSceneLayer('background'),
    models: createSceneLayer('models'),
    effects: createSceneLayer('effects'),
    ui: createSceneLayer('ui'),
    overlay: createSceneLayer('overlay')
  }
  const presentationRoot = new Container()
  const stageRoot = new Container()
  presentationRoot.sortableChildren = true
  stageRoot.sortableChildren = true
  stageRoot.addChild(layers.background, layers.models, layers.effects)
  presentationRoot.addChild(stageRoot, layers.ui)
  app.stage.addChild(presentationRoot, layers.overlay)
  presentationRoot.on('childAdded', (child: Container): void => orderScreenEffect(child))
  const customLayers = new Map<string, Container>()
  const disposers = new Set<StoryDisposeCallback>()
  const pendingActions = new Set<Promise<void>>()
  const backgroundMedia: BackgroundMediaController = createBackgroundMediaController({
    app,
    layer: layers.background,
    offlineMode,
    initialPaused: clock.isPaused,
    isPaused: (): boolean => clock.isPaused,
    deps: createOfflineVideo ? { createOfflineVideo } : undefined
  })
  disposers.add(clock.onPauseChange((paused: boolean): void => backgroundMedia.setPaused(paused)))
  disposers.add((): void => backgroundMedia.destroy())
  let dialogueUiPromise: Promise<DialogueUiState> | null = null
  let dialogueUi: DialogueUiState | null = null
  let fadeOverlay: Graphics | null = null
  let fadeColor: string | null = null
  let destroyed = false
  let fastForwarding = false
  let stopTextLipSync: () => void = (): void => undefined
  // Counts the lines that were shown, hidden or restored, so a line that waited for the dialogue box to open
  // while another one took over does not start a mouth after that.
  let dialogueEpoch: number = 0
  let layoutMode: LayoutModeData = LayoutModes.Normal
  let restoredState: StorySceneState | null = createInitialStorySceneState()
  const positionedModelKeys = new Set<string>()
  let previousStageSize: [number, number] = getStageSize(app)
  const animateLinear = (
    animation: (progress: number) => void,
    timeMs: number,
    signal?: AbortSignal
  ): Promise<void> => {
    if (fastForwarding) {
      animation(1)
      return Promise.resolve()
    }
    return clock.animate(animation, timeMs, signal)
  }
  const delayMs = (timeMs: number): Promise<void> =>
    fastForwarding ? Promise.resolve() : clock.delay(timeMs)
  const waitUntil = (whenFinish: () => boolean): Promise<void> => clock.waitUntil(whenFinish)

  const handleRendererResize = (): void => {
    relayoutScene()
  }
  app.renderer.on('resize', handleRendererResize)

  let idleFloatElapsedMs: number = 0
  const advanceIdleFloat = (deltaMs: number): void => {
    if (!idleFloat || destroyed) return
    idleFloatElapsedMs += Math.min(Math.max(deltaMs, 0), IDLE_FLOAT_MAX_FRAME_MS)
    for (const instance of models.values()) {
      if (instance.model instanceof StaticModelSprite) {
        applyIdleFloat(instance.model, instance.key, idleFloatElapsedMs, app.screen.height)
      }
    }
  }
  if (idleFloat && !offlineMode) {
    const floatStaticPortraits = (ticker: Ticker): void => {
      // The ticker stops while the story is paused, so the portraits hold still with it.
      advanceIdleFloat(ticker.deltaMS)
    }
    app.ticker.add(floatStaticPortraits)
    disposers.add((): void => {
      app.ticker.remove(floatStaticPortraits)
    })
  }

  const pixi: StoryPixiAccessApi = {
    app,
    layers,
    visualEffects,
    createLayer,
    getLayer,
    removeLayer,
    onDispose
  }
  const visualEffectManager = new StoryVisualEffectManager({
    pixi,
    registry: visualEffects,
    resolveTarget: resolveEffectTarget,
    animateLinear,
    offlineMode,
    random
  })

  return {
    layers,
    pixi,
    get fastForwarding(): boolean {
      return fastForwarding
    },
    setFastForwarding(enabled: boolean): void {
      fastForwarding = enabled
    },
    commitState(state: StorySceneState): void {
      restoredState = state
    },
    invalidateState(): void {
      restoredState = null
      // The run was cancelled: a mouth that is still moving belongs to a line that will not finish,
      // and any active realtime video background should freeze in place until resumed or replaced.
      dialogueEpoch += 1
      stopTextLipSync()
      backgroundMedia.pausePlayback()
    },
    stepVisualEffects(deltaMs: number): void {
      visualEffectManager.stepMs(deltaMs)
      advanceIdleFloat(deltaMs)
      backgroundMedia.advanceOfflineTime(deltaMs)
    },
    waitForVisualEffectsReady(): Promise<void> | void {
      const vfxReady: Promise<void> | void = visualEffectManager.waitUntilReady()
      const backgroundReady: Promise<void> | void = backgroundMedia.waitUntilReady()
      if (vfxReady && backgroundReady) {
        return Promise.all([vfxReady, backgroundReady]).then((): void => undefined)
      }
      return vfxReady ?? backgroundReady
    },
    syncBackgroundFrame(signal?: AbortSignal): Promise<void> {
      return backgroundMedia.syncOfflineFrame(signal)
    },
    async restoreState(state: StorySceneState): Promise<void> {
      dialogueEpoch += 1
      stopTextLipSync()
      const previousFastForwarding: boolean = fastForwarding
      fastForwarding = true

      try {
        if (!restoredState) {
          await visualEffectManager.clear(0)
          for (const instance of models.values()) {
            stopModelMotions(instance.model)
            resetModelParameters(instance.model)
            setAlphaFilterValue(ensureAlphaFilter(instance.model, alphaFilterResolution), 0)
            instance.model.visible = false
            instance.model.removeFromParent()
          }
          positionedModelKeys.clear()
          backgroundMedia.hide()
          if (dialogueUi || dialogueUiPromise) {
            await this.hideDialogue()
            resetTelopUi(await getDialogueUi(), alphaFilterResolution)
          }
          if (fadeOverlay) await this.fadeIn({ duration: 0 })
          restoredState = createInitialStorySceneState()
        }
        const previousState: StorySceneState = restoredState
        const layoutChanged: boolean = previousState.layoutMode !== state.layoutMode
        layoutMode = state.layoutMode

        if (state.backgroundKey !== previousState.backgroundKey && state.backgroundKey) {
          await this.setBackground(state.backgroundKey)
        } else if (!state.backgroundKey && previousState.backgroundKey) {
          backgroundMedia.hide()
        }

        const modelKeys: Set<string> = new Set([
          ...Object.keys(previousState.models),
          ...Object.keys(state.models)
        ])
        for (const modelKey of modelKeys) {
          const previousModel: StoryModelSceneState | undefined = previousState.models[modelKey]
          const nextModel: StoryModelSceneState | undefined = state.models[modelKey]
          if (!nextModel?.visible) {
            if (previousModel?.visible) await this.clearModel({ modelKey })
            continue
          }

          if (!previousModel?.visible) {
            await restoreModelState(modelKey, nextModel)
            continue
          }

          if (layoutChanged || !sameValue(previousModel.position, nextModel.position)) {
            await this.moveModel({
              modelKey,
              from: previousModel.position,
              to: nextModel.position,
              moveSpeed: MoveSpeed.Immediate
            })
            if (layoutChanged) layoutModel(getModel(modelKey))
          }
          const lastFrameChanged: boolean = !sameValue(previousModel.lastFrame, nextModel.lastFrame)
          const removedParameters: boolean = Object.keys(previousModel.parameters).some(
            (paramId: string): boolean => !(paramId in nextModel.parameters)
          )
          const hasLastFrame: boolean = Boolean(
            nextModel.lastFrame.motion || nextModel.lastFrame.facial
          )
          // Replaying a motion only rewrites parameters it has curves for, so removed
          // parameters (e.g. ParamSize) must be reset to their defaults explicitly.
          if (removedParameters) {
            Object.keys(previousModel.parameters).forEach((paramId: string): void => {
              if (!(paramId in nextModel.parameters)) resetModelParameter(modelKey, paramId)
            })
          }
          if (lastFrameChanged || (removedParameters && hasLastFrame)) {
            await this.playMotion({
              modelKey,
              motion: nextModel.lastFrame.motion ?? undefined,
              facial: nextModel.lastFrame.facial ?? undefined
            })
          }
          const changedParameters = Object.entries(nextModel.parameters).filter(
            ([paramId, value]: [string, number]): boolean =>
              previousModel.parameters[paramId] !== value
          )
          if (changedParameters.length > 0) {
            await this.setModelParameters({
              modelKey,
              params: changedParameters.map(([paramId, value]: [string, number]) => ({
                paramId,
                start: value,
                end: value,
                curve: Curves.Linear,
                duration: 0
              }))
            })
          }
          if (previousModel.hologram !== nextModel.hologram) {
            await setLayoutHologram(modelKey, nextModel.hologram)
          }
        }

        if (!sameValue(previousState.dialogue, state.dialogue) && state.dialogue) {
          // A restored line is shown as it was left, without being said again.
          await this.showDialogue({
            speaker: state.dialogue.speaker,
            content: state.dialogue.content,
            modelKey: state.dialogue.modelKey ?? undefined,
            lipSync: false
          })
        } else if (previousState.dialogue && !state.dialogue && (dialogueUi || dialogueUiPromise)) {
          await this.hideDialogue()
        }

        if (!sameValue(previousState.fade, state.fade) && state.fade) {
          await this.fadeOut({ color: state.fade.color, duration: 0 })
        } else if (previousState.fade && !state.fade && fadeOverlay) {
          await this.fadeIn({ duration: 0 })
        }

        for (const [effectId, previousEffect] of Object.entries(previousState.effects)) {
          const nextEffect = state.effects[effectId]
          if (!nextEffect || !sameValue(previousEffect, nextEffect)) {
            await this.removeEffect({ effectId, duration: 0 })
          }
        }
        for (const [effectId, effectState] of Object.entries(state.effects)) {
          if (sameValue(previousState.effects[effectId], effectState)) continue
          await this.applyEffect({
            effectId,
            target: effectState.target,
            effect: effectState.effect,
            duration: 0,
            blocking: true
          })
        }
        restoredState = state
      } finally {
        fastForwarding = previousFastForwarding
      }
    },
    async waitForPendingActions(): Promise<void> {
      while (pendingActions.size > 0) {
        await Promise.allSettled(Array.from(pendingActions))
      }
    },
    async setLayoutMode(mode: LayoutModeData): Promise<void> {
      layoutMode = mode
    },
    async setBackground(backgroundKey: string): Promise<void> {
      const resolved: ResolvedAsset<BackgroundAsset> = resolveBackgroundUrl(backgroundKey)
      await backgroundMedia.setBackground(backgroundKey, resolved.url)
    },
    async showModel(options: StoryModelAppearOptions): Promise<void> {
      const { model } = attachModel(options.modelKey)
      setModelPositionRel(model, getStageSize(app), sideToPosition(options.position, layoutMode))
      positionedModelKeys.add(options.modelKey)
      await setLayoutHologram(options.modelKey, options.hologram)

      if (fastForwarding) {
        await applyModelLastFrame(model, options.motion, options.facial)
        setAlphaFilterValue(ensureAlphaFilter(model, alphaFilterResolution), 1)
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
    },
    async clearModel(options: StoryModelClearOptions): Promise<void> {
      const { model } = getModel(options.modelKey)
      if (fastForwarding) {
        setAlphaFilterValue(ensureAlphaFilter(model, alphaFilterResolution), 0)
        await setLayoutHologram(options.modelKey, false)
        model.visible = false
        model.removeFromParent()
        return
      }
      await hideModelWithFade(model, MODEL_HIDE_TIME_MS, animateLinear, alphaFilterResolution)
      await setLayoutHologram(options.modelKey, false)
      model.visible = false
      model.removeFromParent()
    },
    async moveModel(options: StoryModelMoveOptions): Promise<void> {
      const { model } = getModel(options.modelKey)
      const from: PositionRel = sideToPosition(options.from, layoutMode)
      const to: PositionRel = sideToPosition(options.to, layoutMode)
      positionedModelKeys.add(options.modelKey)
      if (fastForwarding) {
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
    },
    async playMotion(options: StoryMotionOptions): Promise<void> {
      const { model } = attachModel(options.modelKey)
      if (fastForwarding) {
        await applyModelLastFrame(model, options.motion, options.facial)
        return
      }
      await applyAndWaitModelMotion(model, waitUntil, options.motion, options.facial)
    },
    async setModelParameters(options: StoryModelParameterOptions): Promise<void> {
      const { model } = getModel(options.modelKey)
      if (fastForwarding) {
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
    },
    async showDialogue(options: StoryDialogueOptions): Promise<void> {
      const ui: DialogueUiState = await getDialogueUi()
      const epoch: number = ++dialogueEpoch
      stopTextLipSync()

      resetDialogueUi(ui)
      setDialogueUiData(ui, options.speaker, options.content)

      if (fastForwarding) {
        await showDialogueBackground(ui, animateLinear)
        ui.textSprite.reveal(ui.textSprite.length)
        return
      }

      if (!ui.talkShown) {
        await showDialogueBackground(ui, animateLinear)
      }

      const waits: Promise<unknown>[] = []
      const modelInstance: StoryModelInstance | null = options.modelKey
        ? getModel(options.modelKey)
        : null
      const lipSync: boolean = options.lipSync ?? true
      const internalModel: Live2DInternalModelLike | null =
        modelInstance && isLive2DModel(modelInstance.model)
          ? getInternalModel(modelInstance.model)
          : null
      if (modelInstance && options.voiceKey) {
        const resolvedVoice: ResolvedAsset<VoiceAsset> = resolveVoiceUrl(options.voiceKey)
        // The mouth follows the voice. The export plays its voices itself, so it moves the mouth itself too.
        let voiceLipSync: VoiceLipSync | undefined
        if (internalModel && !speakModel) {
          if (lipSync) {
            voiceLipSync = startVoiceLipSync(
              internalModel,
              createAnalyserLevelReader(internalModel),
              (): number => clock.elapsedTimeMs
            )
          } else {
            driveMouth(internalModel, null)
          }
        }
        const speaking: Promise<void> = speakModel
          ? speakModel({
              model: modelInstance.model,
              modelKey: modelInstance.key,
              voiceKey: options.voiceKey,
              voiceUrl: resolvedVoice.url,
              lipSync
            })
          : speakLive2DModel(modelInstance.model, resolvedVoice.url)
        waits.push(speaking.finally((): void => voiceLipSync?.finish()))
      } else if (textLipSync && lipSync && internalModel && epoch === dialogueEpoch) {
        // Without a voice the model "says" the text, at its own pace, and the line lasts until it has been
        // said, which is longer than it takes to type.
        const textMouth: TextLipSync = startTextLipSync(
          internalModel,
          richTextPlainText(options.content),
          (): number => clock.elapsedTimeMs
        )
        stopTextLipSync = textMouth.stop
        waits.push(delayMs(textMouth.durationMs))
      }
      waits.push(startDisplayDialogueContent(ui, animateLinear))

      await Promise.all(waits)
    },
    async hideDialogue(): Promise<void> {
      const ui: DialogueUiState = await getDialogueUi()
      dialogueEpoch += 1
      stopTextLipSync()
      await hideDialogueBackground(ui, animateLinear)
    },
    async showTelop(options: StoryTelopOptions): Promise<void> {
      if (fastForwarding) return
      const ui: DialogueUiState = await getDialogueUi()
      ui.telopText.text = options.content
      await showTelop(ui, animateLinear, alphaFilterResolution)
      await delayMs(TELOP_HOLD_TIME_MS)
      await hideTelop(ui, animateLinear, alphaFilterResolution)
    },
    async fadeOut(options: StoryFadeOutOptions): Promise<void> {
      const overlay: Graphics = getFadeOverlay()

      fadeColor = options.color
      drawFadeOverlay(overlay, app, options.color)
      overlay.visible = true
      orderScreenEffects()
      if (fastForwarding) {
        overlay.alpha = 1
        return
      }
      await animateLinear((progress: number): void => {
        overlay.alpha = progress
      }, secondsToMs(options.duration))
    },
    async fadeIn(options: StoryFadeInOptions): Promise<void> {
      if (!fadeOverlay) return

      const overlay: Graphics = fadeOverlay
      if (fastForwarding) {
        overlay.alpha = 0
        overlay.visible = false
        orderScreenEffects()
        return
      }
      const startAlpha: number = overlay.alpha
      await animateLinear((progress: number): void => {
        overlay.alpha = startAlpha * (1 - progress)
      }, secondsToMs(options.duration))
      overlay.visible = false
      orderScreenEffects()
    },
    async applyEffect(options: StoryApplyEffectOptions): Promise<void> {
      const effectName: string =
        options.effect.type === 'Ext' ? options.effect.name : options.effect.type
      const config: unknown = options.effect.type === 'Ext' ? options.effect.config : options.effect
      if (options.effect.type === 'Ext' && !visualEffects.has(effectName)) {
        return
      }
      await visualEffectManager.apply({
        effectId: options.effectId,
        effectName,
        target: options.target,
        config,
        durationMs: secondsToMs(options.duration),
        blocking: options.blocking,
        signal: options.signal
      })
    },
    async removeEffect(options: StoryRemoveEffectOptions): Promise<void> {
      await visualEffectManager.remove(options.effectId, secondsToMs(options.duration))
    },
    destroy
  }

  function createSceneLayer(name: StoryLayerName): Container {
    const layer = new Container()
    layer.sortableChildren = true
    layer.zIndex = LAYER_Z_INDEX[name]
    return layer
  }

  function createLayer(id: string, options: StoryCreateLayerOptions = {}): Container {
    const existing = customLayers.get(id)
    if (existing) return existing

    const layer = new Container()
    layer.sortableChildren = true
    layer.zIndex = resolveCustomLayerZIndex(options)
    customLayers.set(id, layer)
    stageRoot.addChild(layer)

    return layer
  }

  function getLayer(id: string): Container | null {
    return customLayers.get(id) ?? null
  }

  function removeLayer(id: string): void {
    const layer = customLayers.get(id)
    if (!layer) return

    customLayers.delete(id)
    layer.removeFromParent()
    layer.destroy({ children: true })
  }

  function onDispose(dispose: StoryDisposeCallback): () => void {
    disposers.add(dispose)
    return () => {
      disposers.delete(dispose)
    }
  }

  function trackPendingAction(task: Promise<void>): void {
    pendingActions.add(task)
    void task.finally((): void => {
      pendingActions.delete(task)
    })
  }

  function getDialogueUi(): Promise<DialogueUiState> {
    dialogueUiPromise ??= createDialogueUi(app, layers.ui, fontFamily, alphaFilterResolution).then(
      (createdUi: DialogueUiState): DialogueUiState => {
        dialogueUi = createdUi
        layoutDialogueUi(createdUi, app)
        return createdUi
      }
    )
    return dialogueUiPromise
  }

  function getFadeOverlay(): Graphics {
    if (fadeOverlay) return fadeOverlay

    fadeOverlay = new Graphics()
    fadeOverlay.visible = false
    fadeOverlay.alpha = 0
    fadeOverlay.zIndex = FADE_OVERLAY_Z_INDEX
    presentationRoot.addChild(fadeOverlay)

    return fadeOverlay
  }

  // Whole-screen effects are children of the presentation root next to the stage, the dialogue UI and the fade.
  function orderScreenEffect(child: Container): void {
    if (child === stageRoot || child === layers.ui || child === fadeOverlay) return
    child.zIndex = fadeOverlay?.visible ? SCREEN_EFFECT_ABOVE_FADE_Z_INDEX : 0
  }

  function orderScreenEffects(): void {
    for (const child of presentationRoot.children) orderScreenEffect(child)
  }

  function attachModel(modelKey: string): StoryModelInstance {
    const instance = getModel(modelKey)
    const { model } = instance

    prepareModel(instance)

    if (model.parent !== layers.models) {
      model.removeFromParent()
      layers.models.addChild(model)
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
    const internalModel: Live2DInternalModelLike = getInternalModel(model)
    internalModel.extendParallelMotionManager?.(2)

    layoutModel(instance)
    ensureAlphaFilter(model, alphaFilterResolution)
  }

  function layoutModel(instance: StoryModelInstance): void {
    const { asset, model } = instance
    const internalModel: Live2DInternalModelLike = getInternalModel(model)
    model.anchor.set(0.5, asset.anchor)
    model.scale.set(
      (app.screen.height / internalModel.originalHeight) *
        (layoutMode === LayoutModes.Normal ? asset.normalScale : asset.smallScale)
    )
  }

  function relayoutScene(): void {
    if (destroyed) return

    const [previousWidth, previousHeight]: [number, number] = previousStageSize
    const nextStageSize: [number, number] = getStageSize(app)
    const [nextWidth, nextHeight]: [number, number] = nextStageSize
    if (nextWidth <= 0 || nextHeight <= 0) return

    backgroundMedia.relayout()

    for (const instance of models.values()) {
      const { model } = instance
      if (model.parent !== layers.models && !positionedModelKeys.has(instance.key)) continue

      const relativeX: number = previousWidth > 0 ? model.position.x / previousWidth : 0.5
      const relativeY: number = previousHeight > 0 ? model.position.y / previousHeight - 0.3 : 0.5
      layoutModel(instance)
      model.position.set(nextWidth * relativeX, nextHeight * (relativeY + 0.3))
    }

    if (dialogueUi) layoutDialogueUi(dialogueUi, app)
    if (fadeOverlay && fadeColor) drawFadeOverlay(fadeOverlay, app, fadeColor)

    previousStageSize = nextStageSize
  }

  function resolveEffectTarget(target: EffectTargetData): StoryVisualEffectTarget {
    if (target.type === 'Stage') return { type: 'Stage', container: stageRoot }
    if (target.type === 'Screen') return { type: 'Screen', container: presentationRoot }

    const model: StoryModelInstance = getModel(target.model)
    prepareModel(model)
    return { type: 'Model', container: model.model, model }
  }

  async function setLayoutHologram(modelKey: string, enabled: boolean): Promise<void> {
    const effectId: string = `${LAYOUT_HOLOGRAM_EFFECT_PREFIX}${modelKey}`
    if (!enabled) {
      await visualEffectManager.remove(effectId, 0)
      return
    }
    await visualEffectManager.apply({
      effectId,
      effectName: 'Hologram',
      target: { type: 'Model', model: modelKey },
      durationMs: 0
    })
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
    setAlphaFilterValue(ensureAlphaFilter(model, alphaFilterResolution), 1)
    await setLayoutHologram(modelKey, state.hologram)
  }

  function resetModelParameter(modelKey: string, paramId: string): void {
    const model: StoryModelDisplay = getModel(modelKey).model
    if (!isLive2DModel(model)) return

    const internalModel: Live2DInternalModelLike = getInternalModel(model)
    const coreModel: Live2DCoreModelLike | undefined = internalModel.coreModel
    const id: unknown = internalModel.getIdSafe?.(paramId) ?? paramId
    const parameterIndex: number | undefined = coreModel?.getParameterIndex?.(id)
    const defaultValue: number | undefined =
      parameterIndex === undefined
        ? undefined
        : coreModel?.getParameterDefaultValue?.(parameterIndex)
    setModelParameter(model, paramId, defaultValue ?? 0)
  }

  function getModel(modelKey: string): StoryModelInstance {
    const model = models.get(modelKey)
    if (!model) {
      throw new Error(`模型未预加载: ${modelKey}`)
    }
    return model
  }

  function destroy(): void {
    if (destroyed) return
    destroyed = true
    app.renderer.off('resize', handleRendererResize)

    for (const dispose of disposers) {
      dispose()
    }
    disposers.clear()

    for (const id of [...customLayers.keys()]) {
      removeLayer(id)
    }

    visualEffectManager.destroy()

    for (const layer of Object.values(layers)) {
      layer.removeChildren()
      layer.removeFromParent()
      layer.destroy()
    }
    stageRoot.removeFromParent()
    stageRoot.destroy()
    presentationRoot.removeFromParent()
    presentationRoot.destroy()
  }
}

function sameValue(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right)
}

function resolveCustomLayerZIndex(options: StoryCreateLayerOptions): number {
  return typeof options.zIndex === 'number' ? options.zIndex : LAYER_Z_INDEX.effects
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

/** Peak distance a static portrait floats from its place, as a share of the stage height. */
const IDLE_FLOAT_AMPLITUDE: number = 0.004
const IDLE_FLOAT_PERIOD_MS: number = 6500
// A resumed ticker can report the whole paused interval; cap it so the float does not jump.
const IDLE_FLOAT_MAX_FRAME_MS: number = 50

const idleFloatPhases: WeakMap<StaticModelSprite, number> = new WeakMap()

/** Each portrait starts at its own point of the wave, so several of them do not move in unison. */
function getIdleFloatPhaseMs(model: StaticModelSprite, key: string): number {
  const known: number | undefined = idleFloatPhases.get(model)
  if (known !== undefined) return known

  let phaseMs: number = 0
  for (let index: number = 0; index < key.length; index += 1) {
    phaseMs = (phaseMs * 31 + key.charCodeAt(index)) % IDLE_FLOAT_PERIOD_MS
  }
  idleFloatPhases.set(model, phaseMs)
  return phaseMs
}

/**
 * Offsets the portrait with a sine wave, which eases in and out at both ends. It uses the pivot
 * rather than the position, so moves and layout, which own the position, are not disturbed.
 */
function applyIdleFloat(
  model: StaticModelSprite,
  key: string,
  elapsedMs: number,
  stageHeight: number
): void {
  if (model.scale.y <= 0) {
    model.pivot.y = 0
    return
  }

  const angle: number =
    ((elapsedMs + getIdleFloatPhaseMs(model, key)) / IDLE_FLOAT_PERIOD_MS) * Math.PI * 2
  const offset: number = Math.sin(angle) * IDLE_FLOAT_AMPLITUDE * stageHeight
  model.pivot.y = -offset / model.scale.y
}

function getStageSize(app: Application): [number, number] {
  return [app.screen.width, app.screen.height]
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
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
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
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>,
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
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>,
  filterResolution: number
): Promise<void> {
  const alphaFilter: AlphaFilter = ensureAlphaFilter(model, filterResolution)
  return animateLinear((progress: number): void => {
    setAlphaFilterValue(alphaFilter, 1 - progress)
  }, timeMs)
}

async function createDialogueUi(
  app: Application,
  layer: Container,
  fontFamily: string,
  filterResolution: number
): Promise<DialogueUiState> {
  const [textBackgroundTexture, textUnderlineTexture, telopTexture]: [Texture, Texture, Texture] =
    await Promise.all([
      Assets.load<Texture>(uiTextBackgroundUrl),
      Assets.load<Texture>(uiTextUnderlineUrl),
      Assets.load<Texture>(uiTelopUrl)
    ])
  const screenWidth: number = app.screen.width
  const screenHeight: number = app.screen.height
  const root: Container = new Container()
  const textBackgroundSprite: Sprite = createTextBackgroundSprite(
    textBackgroundTexture,
    screenWidth,
    screenHeight
  )
  const textUnderlineSprite: Sprite = createTextUnderlineSprite(
    textUnderlineTexture,
    screenWidth,
    screenHeight
  )
  const textSprite: RichDialogueText = createDialogueText(screenWidth, screenHeight, fontFamily)
  const textSpeakerSprite: Text = createSpeakerText(
    screenWidth,
    screenHeight,
    textUnderlineSprite.y - screenWidth / 42,
    fontFamily
  )
  const { container: telopContainer, text: telopText }: { container: Container; text: Text } =
    createTelopContainer(telopTexture, screenWidth, screenHeight, fontFamily, filterResolution)

  root.addChild(
    textBackgroundSprite,
    textUnderlineSprite,
    textSprite,
    textSpeakerSprite,
    telopContainer
  )
  layer.addChild(root)

  return {
    root,
    layoutWidth: screenWidth,
    layoutHeight: screenHeight,
    textBackgroundSprite,
    textUnderlineSprite,
    textSprite,
    textSpeakerSprite,
    telopContainer,
    telopText,
    talkShown: false,
    content: ''
  }
}

function layoutDialogueUi(ui: DialogueUiState, app: Application): void {
  const scaleX: number = app.screen.width / ui.layoutWidth
  const scaleY: number = app.screen.height / ui.layoutHeight
  ui.root.scale.set(scaleX, scaleY)
}

function createTextBackgroundSprite(
  texture: Texture,
  screenWidth: number,
  screenHeight: number
): Sprite {
  const sprite: Sprite = new Sprite({ texture })
  sprite.anchor.set(0.5)
  sprite.width = screenWidth
  sprite.height = screenHeight
  sprite.x = screenWidth / 2
  sprite.y = screenHeight / 2
  sprite.visible = false
  sprite.alpha = 0
  return sprite
}

function createTextUnderlineSprite(
  texture: Texture,
  screenWidth: number,
  screenHeight: number
): Sprite {
  const sprite: Sprite = new Sprite({ texture })
  const scale: number = screenWidth / 2 / texture.width
  sprite.scale.set(scale)
  sprite.x = screenWidth / 10
  sprite.y = screenHeight / 1.3
  sprite.visible = false
  sprite.alpha = 0
  return sprite
}

function createDialogueText(
  screenWidth: number,
  screenHeight: number,
  fontFamily: string
): RichDialogueText {
  const x: number = screenWidth / 8
  const text: RichDialogueText = new RichDialogueText({
    fontFamily,
    fontSize: screenHeight / 26,
    lineHeight: screenHeight / 19,
    fill: '#FFFFFFDC',
    stroke: { color: '#4A49688D', width: screenHeight / 120, join: 'round' },
    wrapWidth: screenWidth - x * 2
  })
  text.x = x
  text.y = screenHeight / 1.27
  text.visible = false
  text.alpha = 0
  return text
}

function createSpeakerText(
  screenWidth: number,
  screenHeight: number,
  y: number,
  fontFamily: string
): Text {
  const text: Text = new Text({
    text: '',
    style: {
      align: 'left',
      fill: '#FFFFFFF5',
      fontFamily,
      fontSize: screenHeight / 25,
      stroke: { color: '#4A49688D', width: screenHeight / 120, join: 'round' }
    }
  })
  text.x = screenWidth / 9
  text.y = y
  text.visible = false
  text.alpha = 0
  return text
}

function createTelopContainer(
  texture: Texture,
  screenWidth: number,
  screenHeight: number,
  fontFamily: string,
  filterResolution: number
): { container: Container; text: Text } {
  const container: Container = new Container()
  const telopSprite: Sprite = new Sprite({ texture })
  const telopText: Text = new Text({
    text: '',
    style: {
      align: 'center',
      fill: '#FFFFFF',
      fontFamily,
      fontSize: screenHeight / 23
    }
  })

  telopSprite.anchor.set(0.5)
  telopSprite.x = screenWidth / 2
  telopSprite.y = screenHeight / 2
  telopSprite.scale.x = screenWidth / 1920
  telopSprite.height = screenHeight / 8

  telopText.anchor.set(0.5)
  telopText.x = screenWidth / 2 - 10
  telopText.y = screenHeight / 2 + screenHeight / 300

  container.visible = false
  ensureDisplayAlphaFilter(container, filterResolution)
  container.addChild(telopSprite, telopText)

  return { container, text: telopText }
}

function resetDialogueUi(ui: DialogueUiState): void {
  ui.textSpeakerSprite.text = ''
  ui.textSprite.setContent('')
  ui.content = ''
}

function setDialogueUiData(ui: DialogueUiState, speaker: string, content: string): void {
  ui.textSpeakerSprite.text = speaker
  ui.content = content
  ui.textSprite.setContent(content)
}

function showDialogueBackground(
  ui: DialogueUiState,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  ui.talkShown = true
  return Promise.all([
    showDisplayObject(ui.textBackgroundSprite, DIALOGUE_SHOW_TIME_MS, animateLinear),
    showDisplayObject(ui.textUnderlineSprite, DIALOGUE_SHOW_TIME_MS, animateLinear),
    showDisplayObject(ui.textSprite, DIALOGUE_SHOW_TIME_MS, animateLinear),
    showDisplayObject(ui.textSpeakerSprite, DIALOGUE_SHOW_TIME_MS, animateLinear)
  ]).then((): void => undefined)
}

function hideDialogueBackground(
  ui: DialogueUiState,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  ui.talkShown = false
  return Promise.all([
    hideDisplayObject(ui.textBackgroundSprite, DIALOGUE_HIDE_TIME_MS, animateLinear),
    hideDisplayObject(ui.textUnderlineSprite, DIALOGUE_HIDE_TIME_MS, animateLinear),
    hideDisplayObject(ui.textSprite, DIALOGUE_HIDE_TIME_MS, animateLinear),
    hideDisplayObject(ui.textSpeakerSprite, DIALOGUE_HIDE_TIME_MS, animateLinear)
  ]).then((): void => undefined)
}

function startDisplayDialogueContent(
  ui: DialogueUiState,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  const contentLength: number = ui.textSprite.length
  const timeMs: number = contentLength * DIALOGUE_CHAR_TIME_MS
  let previousCharsToShow: number = -1

  return animateLinear((progress: number): void => {
    const charsToShow: number = Math.min(Math.floor(progress * contentLength), contentLength)
    if (charsToShow === previousCharsToShow) {
      return
    }
    previousCharsToShow = charsToShow
    ui.textSprite.reveal(charsToShow)
  }, timeMs)
}

function showTelop(
  ui: DialogueUiState,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>,
  filterResolution: number
): Promise<void> {
  const startX: number = ui.telopContainer.x - 10
  const originalX: number = ui.telopContainer.x
  const alphaFilter: AlphaFilter = ensureDisplayAlphaFilter(ui.telopContainer, filterResolution)

  ui.telopContainer.visible = true
  return animateLinear((progress: number): void => {
    setAlphaFilterValue(alphaFilter, progress)
    ui.telopContainer.x = startX + (originalX - startX) * progress
  }, TELOP_SHOW_TIME_MS)
}

function hideTelop(
  ui: DialogueUiState,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>,
  filterResolution: number
): Promise<void> {
  const startX: number = ui.telopContainer.x
  const originalX: number = ui.telopContainer.x + 10
  const alphaFilter: AlphaFilter = ensureDisplayAlphaFilter(ui.telopContainer, filterResolution)

  return animateLinear((progress: number): void => {
    setAlphaFilterValue(alphaFilter, 1 - progress)
    ui.telopContainer.x = startX + (originalX - startX) * progress
  }, TELOP_HIDE_TIME_MS).then((): void => {
    ui.telopContainer.visible = false
    ui.telopContainer.x = startX
  })
}

function resetTelopUi(ui: DialogueUiState, filterResolution: number): void {
  ui.telopContainer.visible = false
  ui.telopContainer.x = 0
  ui.telopText.text = ''
  setAlphaFilterValue(ensureDisplayAlphaFilter(ui.telopContainer, filterResolution), 0)
}

function showDisplayObject(
  target: Container,
  timeMs: number,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  target.visible = true
  return animateLinear((progress: number): void => {
    target.alpha = progress
  }, timeMs)
}

function hideDisplayObject(
  target: Container,
  timeMs: number,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  return animateLinear((progress: number): void => {
    target.alpha = 1 - progress
  }, timeMs).then((): void => {
    target.visible = false
  })
}

/** Static portraits have no motion, facial or parameter layer, so those operations skip them. */
function isLive2DModel(model: StoryModelDisplay): model is SekaiLive2DModel {
  return !(model instanceof StaticModelSprite)
}

async function playModelLastFrame(
  model: StoryModelDisplay,
  waitUntil: (whenFinish: () => boolean) => Promise<void>,
  motion?: string,
  facial?: string
): Promise<void> {
  if (!isLive2DModel(model)) return

  const managers: [ParallelMotionManagerLike, ParallelMotionManagerLike] =
    getParallelMotionManagers(model)
  stopMotionManagers(managers)
  const waits: Promise<boolean>[] = []

  if (motion) {
    waits.push(managers[0].playMotionLastFrame(motion, 0))
  }
  if (facial) {
    waits.push(managers[1].playMotionLastFrame(facial, 0))
  }

  const results: boolean[] = await Promise.all(waits)
  if (results.includes(false)) {
    await applyAndWaitModelMotion(model, waitUntil, motion, facial)
  } else if (waits.length > 0) {
    await waitForModelMotion(managers, waitUntil)
  }
}

async function applyModelLastFrame(
  model: StoryModelDisplay,
  motion?: string,
  facial?: string
): Promise<void> {
  if (!isLive2DModel(model)) return

  const managers: [ParallelMotionManagerLike, ParallelMotionManagerLike] =
    getParallelMotionManagers(model)
  stopMotionManagers(managers)
  const tasks: Promise<boolean>[] = []

  if (motion) tasks.push(managers[0].playMotionLastFrame(motion, 0))
  if (facial) tasks.push(managers[1].playMotionLastFrame(facial, 0))

  await Promise.all(tasks)
}

export async function applyAndWaitModelMotion(
  model: StoryModelDisplay,
  waitUntil: (whenFinish: () => boolean) => Promise<void>,
  motion?: string,
  facial?: string
): Promise<void> {
  if (!isLive2DModel(model)) return

  const managers: [ParallelMotionManagerLike, ParallelMotionManagerLike] =
    getParallelMotionManagers(model)
  stopMotionManagers(managers)
  const waits: Promise<boolean>[] = []
  const finishEyeComposition: (() => void) | undefined =
    motion && facial ? composeLive2DEyeMotion(getInternalModel(model), ...managers) : undefined

  try {
    if (motion) {
      waits.push(
        managers[0].startMotion(motion, 0, MOTION_PRIORITY_FORCE, {
          ignoreParamIds: resolveMotionIgnoreParamIds(facial, Boolean(finishEyeComposition)),
          loop: false
        })
      )
    }
    if (facial) {
      waits.push(managers[1].startMotion(facial, 0, MOTION_PRIORITY_FORCE, { loop: false }))
    }

    await Promise.all(waits)
    if (waits.length > 0) {
      await waitForModelMotion(managers, waitUntil)
    }
  } finally {
    finishEyeComposition?.()
  }
}

/** Replaces only the facial layer, leaving a running body motion untouched. */
export async function applyAndWaitModelFacial(
  model: StoryModelDisplay,
  waitUntil: (whenFinish: () => boolean) => Promise<void>,
  facial: string
): Promise<void> {
  if (!isLive2DModel(model)) return

  const facialManager: ParallelMotionManagerLike = getParallelMotionManagers(model)[1]
  facialManager.stopAllMotions()
  await facialManager.startMotion(facial, 0, MOTION_PRIORITY_FORCE, { loop: false })
  await waitUntil((): boolean => facialManager.isFinished())
}

function resolveMotionIgnoreParamIds(
  facial: string | undefined,
  composingEyeMotion: boolean
): readonly string[] {
  if (!facial) return []
  return composingEyeMotion ? MOTION_IGNORE_FACE_PARAMS : MOTION_IGNORE_FACE_AND_EYE_PARAMS
}

function closeModelEyes(
  model: StoryModelDisplay,
  timeMs: number,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  if (!isLive2DModel(model)) return Promise.resolve()

  return animateLinear((progress: number): void => {
    setModelEyeOpen(model, 1 - progress)
  }, timeMs)
}

function setModelEyeOpen(model: SekaiLive2DModel, value: number): void {
  const internalModel: Live2DInternalModelLike = getInternalModel(model)
  const eyeBlink: Live2DEyeBlinkLike | undefined = internalModel.eyeBlink
  if (typeof eyeBlink?.setEyeParams === 'function') {
    eyeBlink.setEyeParams(value)
    return
  }

  const coreModel: Live2DCoreModelLike | undefined = internalModel.coreModel
  if (!coreModel) return

  if (coreModel.setParamFloat) {
    coreModel.setParamFloat('PARAM_EYE_L_OPEN', value)
    coreModel.setParamFloat('PARAM_EYE_R_OPEN', value)
    return
  }

  if (coreModel.setParameterValueById) {
    const ids = getEyeBlinkIds(internalModel)
    for (const id of ids) {
      coreModel.setParameterValueById(id, value)
    }
  }
}

function getEyeBlinkIds(internalModel: Live2DInternalModelLike): unknown[] {
  const count: number = internalModel.settings?.getEyeBlinkParameterCount?.() ?? 0
  const ids: unknown[] = []

  for (let index = 0; index < count; index++) {
    const id: unknown = internalModel.settings?.getEyeBlinkParameterId?.(index)
    if (id) {
      ids.push(id)
    }
  }

  return ids.length > 0 ? ids : ['ParamEyeLOpen', 'ParamEyeROpen']
}

function getInternalModel(model: StoryModelDisplay): Live2DInternalModelLike {
  return model.internalModel as Live2DInternalModelLike
}

function getParallelMotionManagers(
  model: SekaiLive2DModel
): [ParallelMotionManagerLike, ParallelMotionManagerLike] {
  const internalModel: Live2DInternalModelLike = getInternalModel(model)
  internalModel.extendParallelMotionManager?.(2)

  const motionManager: ParallelMotionManagerLike | undefined =
    internalModel.parallelMotionManager?.[0]
  const facialManager: ParallelMotionManagerLike | undefined =
    internalModel.parallelMotionManager?.[1]
  if (!motionManager || !facialManager) {
    throw new Error('Live2D parallel motion manager 初始化失败')
  }

  return [motionManager, facialManager]
}

function stopMotionManagers(
  managers: [ParallelMotionManagerLike, ParallelMotionManagerLike]
): void {
  managers[0].stopAllMotions()
  managers[1].stopAllMotions()
}

export function stopModelMotions(model: StoryModelDisplay): void {
  if (!isLive2DModel(model)) return

  stopMotionManagers(getParallelMotionManagers(model))
}

function waitForModelMotion(
  managers: [ParallelMotionManagerLike, ParallelMotionManagerLike],
  waitUntil: (whenFinish: () => boolean) => Promise<void>
): Promise<void> {
  return waitUntil(() => managers[0].isFinished() && managers[1].isFinished())
}

function setAlphaFilterValue(filter: AlphaFilter, alpha: number): void {
  filter.alpha = alpha
  // Disabling AlphaFilter bypasses it (renders at full opacity), so only disable when fully opaque.
  filter.enabled = alpha < 0.9999
}

function ensureAlphaFilter(model: StoryModelDisplay, resolution?: number): AlphaFilter {
  const filters: Filter[] = model.filters ? [...model.filters] : []
  const existing: AlphaFilter | undefined = filters.find(
    (filter: Filter): filter is AlphaFilter => filter instanceof AlphaFilter
  )
  if (existing) {
    if (resolution !== undefined) {
      const existingResolution: number =
        typeof existing.resolution === 'number' ? existing.resolution : 0
      if (resolution > existingResolution) {
        existing.resolution = resolution
      }
    }
    return existing
  }

  const alphaFilter: AlphaFilter = new AlphaFilter({ alpha: 0 })
  alphaFilter.enabled = true
  alphaFilter.resolution = resolution ?? 1
  model.filters = [alphaFilter, ...filters]

  return alphaFilter
}

function ensureDisplayAlphaFilter(
  target: Container | Sprite | Text,
  resolution?: number
): AlphaFilter {
  const currentFilters: readonly Filter[] | Filter | null | undefined = target.filters
  const filters: Filter[] = Array.isArray(currentFilters)
    ? [...currentFilters]
    : currentFilters
      ? [currentFilters]
      : []
  const existing: AlphaFilter | undefined = filters.find(
    (filter: Filter): filter is AlphaFilter => filter instanceof AlphaFilter
  )
  if (existing) {
    if (resolution !== undefined) {
      const existingResolution: number =
        typeof existing.resolution === 'number' ? existing.resolution : 0
      if (resolution > existingResolution) {
        existing.resolution = resolution
      }
    }
    return existing
  }

  const alphaFilter: AlphaFilter = new AlphaFilter({ alpha: 0 })
  alphaFilter.enabled = true
  alphaFilter.resolution = resolution ?? 1
  target.filters = [alphaFilter, ...filters]

  return alphaFilter
}

function animateModelParameter(
  model: StoryModelDisplay,
  param: StoryModelParameterAnimation,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  if (!isLive2DModel(model)) return Promise.resolve()

  const runner: (animation: (progress: number) => void, timeMs: number) => Promise<void> =
    getCurveRunner(param.curve, animateLinear)

  return runner((progress: number): void => {
    const value: number = param.start + (param.end - param.start) * progress
    setModelParameter(model, param.paramId, value)
  }, secondsToMs(param.duration))
}

function getCurveRunner(
  curve: CurveData,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): (animation: (progress: number) => void, timeMs: number) => Promise<void> {
  if (curve === Curves.Sine) {
    return (animation: (progress: number) => void, timeMs: number): Promise<void> =>
      animateSine(animation, timeMs, animateLinear)
  }
  if (curve === Curves.Cosine) {
    return (animation: (progress: number) => void, timeMs: number): Promise<void> =>
      animateCosine(animation, timeMs, animateLinear)
  }
  return animateLinear
}

function setModelParameter(model: StoryModelDisplay, paramId: string, value: number): void {
  if (!isLive2DModel(model)) return

  const internalModel: Live2DInternalModelLike = getInternalModel(model)
  const coreModel: Live2DCoreModelLike | undefined = internalModel.coreModel
  if (!coreModel) return

  if (coreModel.setParameterValueById) {
    const id: unknown = internalModel.getIdSafe?.(paramId) ?? paramId
    coreModel.setParameterValueById(id, value)
    return
  }

  coreModel.setParamFloat?.(paramId, value)
}

function resetModelParameters(model: StoryModelDisplay): void {
  if (!isLive2DModel(model)) return

  const internalModel: Live2DInternalModelLike = getInternalModel(model)
  const coreModel: Live2DCoreModelLike | undefined = internalModel.coreModel
  const parameterCount: number = coreModel?.getParameterCount?.() ?? 0
  for (let index: number = 0; index < parameterCount; index++) {
    const id: unknown = coreModel?.getParameterId?.(index)
    const defaultValue: number | undefined = coreModel?.getParameterDefaultValue?.(index)
    if (id !== undefined && defaultValue !== undefined) {
      coreModel?.setParameterValueById?.(id, defaultValue)
    }
  }
}

function speakLive2DModel(model: StoryModelDisplay, voiceUrl: string): Promise<void> {
  if (!isLive2DModel(model)) return playSekaiSound(voiceUrl, VOICE_VOLUME)
  const speakableModel: SpeakableSekaiLive2DModel = model as SpeakableSekaiLive2DModel

  return new Promise<void>((resolve: () => void, reject: (reason?: unknown) => void): void => {
    void speakableModel
      .speak(voiceUrl, {
        volume: VOICE_VOLUME,
        onFinish: resolve,
        onError: reject
      })
      .then((started: boolean): void => {
        if (!started) {
          resolve()
        }
      })
      .catch(reject)
  })
}

function drawFadeOverlay(overlay: Graphics, app: Application, color: string): void {
  overlay.clear()
  overlay.rect(0, 0, app.screen.width, app.screen.height).fill({ color: hexColorToNumber(color) })
}

function hexColorToNumber(color: string): number {
  return Number.parseInt(color.slice(1), 16)
}

function secondsToMs(seconds: number): number {
  return seconds * 1000
}

function animateCosine(
  animation: (progress: number) => void,
  timeMs: number,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  return animateLinear((progress: number): void => {
    const eased: number = (1 - Math.cos(progress * Math.PI)) / 2
    animation(eased)
  }, timeMs)
}

function animateSine(
  animation: (progress: number) => void,
  timeMs: number,
  animateLinear: (animation: (progress: number) => void, timeMs: number) => Promise<void>
): Promise<void> {
  return animateLinear((progress: number): void => {
    const eased: number = Math.sin((progress * Math.PI) / 2)
    animation(eased)
  }, timeMs)
}
