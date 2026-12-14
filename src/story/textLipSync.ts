import { pinyin } from 'pinyin-pro'
import { buildMouthTrack, sampleMouthTrack, type MouthPose, type MouthTrack } from '@/lib/lipSync'

const MOUTH_OPEN_PARAMETER_ID: string = 'ParamMouthOpenY'
const MOUTH_FORM_PARAMETER_ID: string = 'ParamMouthForm'
const MORA_COUNT_SPREAD: number = 5

function readHan(run: string): string[] {
  return pinyin(run, { toneType: 'num', type: 'array' })
}

type Live2DCoreModelLike = {
  addParameterValueById?: (id: unknown, value: number) => void
}

type Live2DInternalModelLike = {
  readonly coreModel?: Live2DCoreModelLike
  getIdSafe?: (id: string) => unknown
  on?: (event: 'beforeModelUpdate', listener: () => void) => unknown
}

type MouthSpeech = {
  track: MouthTrack
  startMs: number
  now: () => number
}

type MouthLayer = {
  speech?: MouthSpeech
}

const layers: WeakMap<object, MouthLayer> = new WeakMap()

/**
 * The engine calls `beforeModelUpdate` right before it computes the model and restores the saved parameters
 * right after, so a value added here applies to one frame only. Adding instead of setting keeps the mouth
 * shape of the facial expression and returns to it when the track ends. The mouth is read from the clock's
 * time on every frame, so it needs no task of its own: pausing holds it, the video export steps it, and when
 * the track is over it lets go by itself.
 */
function getMouthLayer(internalModel: Live2DInternalModelLike): MouthLayer | undefined {
  const existing: MouthLayer | undefined = layers.get(internalModel)
  if (existing) return existing

  const coreModel: Live2DCoreModelLike | undefined = internalModel.coreModel
  if (!coreModel?.addParameterValueById || !internalModel.on) return undefined

  const layer: MouthLayer = {}
  const openId: unknown =
    internalModel.getIdSafe?.(MOUTH_OPEN_PARAMETER_ID) ?? MOUTH_OPEN_PARAMETER_ID
  const formId: unknown =
    internalModel.getIdSafe?.(MOUTH_FORM_PARAMETER_ID) ?? MOUTH_FORM_PARAMETER_ID
  const addParameterValueById: (id: unknown, value: number) => void =
    coreModel.addParameterValueById.bind(coreModel)
  internalModel.on('beforeModelUpdate', (): void => {
    const speech: MouthSpeech | undefined = layer.speech
    if (!speech) return
    const elapsedMs: number = speech.now() - speech.startMs
    if (elapsedMs >= speech.track.durationMs) {
      layer.speech = undefined
      return
    }
    const pose: MouthPose = sampleMouthTrack(speech.track, elapsedMs)
    addParameterValueById(openId, pose.open)
    addParameterValueById(formId, pose.form)
  })
  layers.set(internalModel, layer)
  return layer
}

/**
 * Moves the model's mouth through a line of text that has no voice, at a natural speaking pace instead of the
 * pace the text is typed at. Nothing waits for it: the line is over when its text is shown, but the mouth may
 * still be finishing. `now` is the playback clock's time in milliseconds. Models without the Cubism 3+
 * parameter API are left alone. The returned function stops the mouth, for when the next line starts or the
 * dialogue hides.
 */
export function startTextLipSync(
  internalModel: Live2DInternalModelLike,
  text: string,
  now: () => number
): () => void {
  const layer: MouthLayer | undefined = getMouthLayer(internalModel)
  if (!layer) return (): void => undefined

  const speech: MouthSpeech = {
    track: buildMouthTrack(text, Infinity, readHan, MORA_COUNT_SPREAD),
    startMs: now(),
    now
  }
  layer.speech = speech
  return (): void => {
    if (layer.speech === speech) layer.speech = undefined
  }
}
