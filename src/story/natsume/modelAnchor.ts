import type { StoryModelDisplay } from '@/story/types'

type DrawableBoundsSource = {
  getDrawableIDs(): string[]
  getDrawableBounds(index: number): { y: number; height: number }
}

// Sekai models share a mouth mask drawable (`Mouth_Mask`, sometimes with a number suffix). The face
// sits a fixed distance above it in the Live2D canvas; measured on one model.
const MOUTH_MASK_ID: RegExp = /^Mouth_Mask\d*$/
const FACE_ABOVE_MOUTH: number = 171
// Used when the model has no mouth mask: where the face sits, as a fraction of the canvas height.
const FALLBACK_FACE_FRACTION: number = 0.295

export type ModelAnchor = 'face' | 'head' | 'feet'

/** The vertical position of an anchor in the model's canvas, in canvas pixels from the top. */
export function modelAnchorCanvasY(model: StoryModelDisplay, anchor: ModelAnchor): number {
  if (anchor === 'face') return faceCanvasY(model)
  // Taken while nothing else is attached to the model, so only the drawn model is measured.
  const bounds = model.getLocalBounds()
  return anchor === 'head' ? bounds.minY : bounds.maxY
}

function faceCanvasY(model: StoryModelDisplay): number {
  const internalModel: unknown = model.internalModel
  if (hasDrawableBounds(internalModel)) {
    const index: number = internalModel
      .getDrawableIDs()
      .findIndex((id: string): boolean => MOUTH_MASK_ID.test(id))
    if (index >= 0) {
      const mouth = internalModel.getDrawableBounds(index)
      return mouth.y + mouth.height / 2 - FACE_ABOVE_MOUTH
    }
  }
  return model.internalModel.height * FALLBACK_FACE_FRACTION
}

function hasDrawableBounds(value: unknown): value is DrawableBoundsSource {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as DrawableBoundsSource).getDrawableIDs === 'function' &&
    typeof (value as DrawableBoundsSource).getDrawableBounds === 'function'
  )
}
