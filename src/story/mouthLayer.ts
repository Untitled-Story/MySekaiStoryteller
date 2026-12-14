import type { MouthPose } from '@/lib/lipSync'

const MOUTH_OPEN_PARAMETER_ID: string = 'ParamMouthOpenY'
const MOUTH_FORM_PARAMETER_ID: string = 'ParamMouthForm'

type Live2DCoreModelLike = {
  addParameterValueById?: (id: unknown, value: number) => void
}

export type MouthModelLike = {
  readonly coreModel?: Live2DCoreModelLike
  /** The engine's own lip sync, which adds the loudness of a playing voice to the mouth. */
  lipSync?: boolean
  getIdSafe?: (id: string) => unknown
  on?: (event: 'beforeModelUpdate', listener: () => void) => unknown
}

/** Gives the pose to add to the mouth for the frame about to be drawn, or null once there is nothing left. */
export type MouthPoseSource = () => MouthPose | null

type MouthLayer = {
  source?: MouthPoseSource
}

const layers: WeakMap<object, MouthLayer> = new WeakMap()

/**
 * The engine calls `beforeModelUpdate` right before it computes the model and restores the saved parameters
 * right after, so a value added here applies to one frame only. Adding instead of setting keeps the mouth
 * shape of the facial expression and returns to it when the source is done. Taking over the mouth also turns
 * off the engine's own lip sync, so a voice moves the mouth only the way the story asks for.
 */
function getMouthLayer(internalModel: MouthModelLike): MouthLayer | undefined {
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
    const source: MouthPoseSource | undefined = layer.source
    if (!source) return
    const pose: MouthPose | null = source()
    if (!pose) {
      if (layer.source === source) layer.source = undefined
      return
    }
    addParameterValueById(openId, pose.open)
    addParameterValueById(formId, pose.form)
  })
  internalModel.lipSync = false
  layers.set(internalModel, layer)
  return layer
}

/**
 * Makes `source` the one that moves the model's mouth, in place of any before it; `null` leaves the mouth
 * still. The returned function lets go of the mouth, unless another source has taken it over since. Models
 * without the Cubism 3+ parameter API are left alone, which gives `undefined`.
 */
export function driveMouth(
  internalModel: MouthModelLike,
  source: MouthPoseSource | null
): (() => void) | undefined {
  const layer: MouthLayer | undefined = getMouthLayer(internalModel)
  if (!layer) return undefined

  layer.source = source ?? undefined
  return (): void => {
    if (source && layer.source === source) layer.source = undefined
  }
}
