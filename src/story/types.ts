import type { Application, Container } from 'pixi.js'
import type { BackgroundAsset, ModelAsset, ProjectAssets, VoiceAsset } from '@/project/assets'
import type {
  CurveData,
  EffectTargetData,
  HexColorData,
  LayoutModeData,
  LeafSnippetData,
  MoveSpeedData,
  PositionData,
  SnippetData,
  StoryData,
  VisualEffectData
} from './schema'
import type { ModelRegistry } from '@/modelRegistry/schema'
import type { SekaiLive2DModel } from '@/lib/live2d'
import type { StaticModelSprite } from '@/lib/staticModel'
import type { StoryVisualEffectRegistry } from './vfx'
import type { StoryPlaybackClock } from './playbackClock'
import type { StorySceneState } from './state'

export type { LeafSnippetData, SnippetData, StoryData } from './schema'

export type StoryModelDisplay = SekaiLive2DModel | StaticModelSprite

export type StoryModelInstance = {
  key: string
  asset: ModelAsset
  model: StoryModelDisplay
}

export type ResolvedAsset<TAsset> = {
  key: string
  asset: TAsset
  url: string
}

export type StoryLayerName = 'background' | 'models' | 'effects' | 'ui' | 'overlay'

export type StoryLayers = Record<StoryLayerName, Container>

export type StoryCreateLayerOptions = {
  zIndex?: number
}

export type StoryDisposeCallback = () => void

export type StoryPixiAccessApi = {
  readonly app: Application
  readonly layers: StoryLayers
  readonly visualEffects: StoryVisualEffectRegistry
  createLayer(id: string, options?: StoryCreateLayerOptions): Container
  getLayer(id: string): Container | null
  removeLayer(id: string): void
  onDispose(dispose: StoryDisposeCallback): () => void
}

export type StoryModelAppearOptions = {
  modelKey: string
  position: PositionData
  motion?: string
  facial?: string
  hologram: boolean
}

export type StoryModelClearOptions = {
  modelKey: string
}

export type StoryModelMoveOptions = {
  modelKey: string
  from: PositionData
  to: PositionData
  moveSpeed: MoveSpeedData
}

export type StoryMotionOptions = {
  modelKey: string
  motion?: string
  facial?: string
}

export type StoryModelParameterAnimation = {
  paramId: string
  start: number
  end: number
  curve: CurveData
  duration: number
}

export type StoryModelParameterOptions = {
  modelKey: string
  params: StoryModelParameterAnimation[]
}

export type StoryDialogueOptions = {
  speaker: string
  content: string
  modelKey?: string
  voiceKey?: string
  /** Whether the model's mouth moves with the voice, or with the text when there is none. Defaults to true. */
  lipSync?: boolean
}

export type StoryTelopOptions = {
  content: string
}

export type StoryFadeOutOptions = {
  color: HexColorData
  duration: number
}

export type StoryFadeInOptions = {
  duration: number
}

export type StoryApplyEffectOptions = {
  effectId: string
  target: EffectTargetData
  effect: VisualEffectData
  duration: number
  blocking: boolean
  signal?: AbortSignal
}

export type StoryRemoveEffectOptions = {
  effectId: string
  duration: number
}

export type StorySpeakContext = {
  model: StoryModelInstance['model']
  modelKey: string
  voiceKey: string
  voiceUrl: string
  /** Whether the model's mouth moves with the voice. */
  lipSync: boolean
}

export type StorySpeakHandler = (context: StorySpeakContext) => Promise<void>

export type StorySceneApi = {
  readonly layers: StoryLayers
  readonly pixi: StoryPixiAccessApi
  readonly fastForwarding: boolean
  setFastForwarding(enabled: boolean): void
  commitState(state: StorySceneState): void
  invalidateState(): void
  restoreState(state: StorySceneState): Promise<void>
  waitForPendingActions(): Promise<void>
  stepVisualEffects(deltaMs: number): void
  waitForVisualEffectsReady(): Promise<void> | void
  syncBackgroundFrame(signal?: AbortSignal): Promise<void>
  setLayoutMode(mode: LayoutModeData): Promise<void>
  setBackground(backgroundKey: string): Promise<void>
  showModel(options: StoryModelAppearOptions): Promise<void>
  clearModel(options: StoryModelClearOptions): Promise<void>
  moveModel(options: StoryModelMoveOptions): Promise<void>
  playMotion(options: StoryMotionOptions): Promise<void>
  setModelParameters(options: StoryModelParameterOptions): Promise<void>
  showDialogue(options: StoryDialogueOptions): Promise<void>
  hideDialogue(): Promise<void>
  showTelop(options: StoryTelopOptions): Promise<void>
  fadeOut(options: StoryFadeOutOptions): Promise<void>
  fadeIn(options: StoryFadeInOptions): Promise<void>
  applyEffect(options: StoryApplyEffectOptions): Promise<void>
  removeEffect(options: StoryRemoveEffectOptions): Promise<void>
  destroy(): void
}

export type StoryRuntime = {
  app: Application
  clock: StoryPlaybackClock
  dataPath: string
  projectPath: string
  assets: ProjectAssets
  modelRegistry: ModelRegistry
  models: Map<string, StoryModelInstance>
  scene: StorySceneApi
  pixi: StoryPixiAccessApi
  resolveModelUrl(modelKey: string): ResolvedAsset<ModelAsset>
  resolveBackgroundUrl(backgroundKey: string): ResolvedAsset<BackgroundAsset>
  resolveVoiceUrl(voiceKey: string): ResolvedAsset<VoiceAsset>
}

export type StoryDispatcherStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type StoryDispatcherEvent =
  | { type: 'story:start'; story: StoryData }
  | { type: 'story:complete'; story: StoryData }
  | { type: 'story:cancel'; story: StoryData }
  | { type: 'story:pause'; story: StoryData }
  | { type: 'story:resume'; story: StoryData }
  | { type: 'story:error'; story: StoryData; error: unknown }
  | { type: 'snippet:start'; snippet: SnippetData; path: readonly number[] }
  | { type: 'snippet:complete'; snippet: SnippetData; path: readonly number[] }
  | { type: 'snippet:error'; snippet: SnippetData; path: readonly number[]; error: unknown }

export type StoryDispatcherOptions = {
  signal?: AbortSignal
  onEvent?: (event: StoryDispatcherEvent) => void
}

export type StoryRunOptions = {
  pauseAfterSnippetId?: string
  initialState?: StorySceneState
}

export type SnippetContext<TSnippet extends LeafSnippetData = LeafSnippetData> = {
  snippet: TSnippet
  runtime: StoryRuntime
  signal: AbortSignal
  path: readonly number[]
}

export interface Snippet {
  run(): Promise<void>
}

export type SnippetConstructor<TSnippet extends LeafSnippetData = LeafSnippetData> = new (
  context: SnippetContext<TSnippet>
) => Snippet

export type SnippetByType<TType extends LeafSnippetData['type']> = Extract<
  LeafSnippetData,
  { type: TType }
>

export type SnippetRegistry = {
  [TType in LeafSnippetData['type']]: SnippetConstructor<SnippetByType<TType>>
}

export class StoryAbortError extends Error {
  constructor(message = 'Story playback cancelled') {
    super(message)
    this.name = 'StoryAbortError'
  }
}

export class StorySnippetError extends Error {
  readonly snippet: SnippetData
  readonly path: readonly number[]
  readonly cause: unknown

  constructor(snippet: SnippetData, path: readonly number[], cause: unknown) {
    super(`Snippet failed at ${formatSnippetPath(path)}: ${snippet.type}`)
    this.name = 'StorySnippetError'
    this.snippet = snippet
    this.path = path
    this.cause = cause
  }
}

export function formatSnippetPath(path: readonly number[]): string {
  return path.length > 0 ? path.join('.') : '<root>'
}
