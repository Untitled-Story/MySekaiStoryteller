type EyeBlinkCoreModel = {
  getParameterValueById?: (id: unknown) => number
  setParameterValueById?: (id: unknown, value: number, weight?: number) => unknown
}

type EyeBlinkController = {
  updateParameters?: (model: EyeBlinkCoreModel, deltaTimeSeconds: number) => void
}

const composedBlinks: WeakSet<object> = new WeakSet<object>()

type InternalModelWithEyeBlink = {
  readonly eyeBlink?: EyeBlinkController
}

/**
 * The engine's auto-blink writes the eye-open parameters directly (1 while waiting, then 1 to 0 to 1 while
 * blinking), and it runs whenever no motion is updating, which includes every frame after a facial motion has
 * finished. That turns closed or wide eyes into normal ones. Here every value the blink writes is multiplied by
 * the eye openness already in place, so a closed eye stays closed and a wide eye blinks and returns to wide;
 * with a normal eye (1) nothing changes.
 */
export function composeEyeBlinkWithEyeShape(internalModel: object): void {
  const eyeBlink: EyeBlinkController | undefined = (internalModel as InternalModelWithEyeBlink)
    .eyeBlink
  if (eyeBlink && composedBlinks.has(eyeBlink)) return
  const updateParameters: EyeBlinkController['updateParameters'] = eyeBlink?.updateParameters
  if (!eyeBlink || typeof updateParameters !== 'function') return

  composedBlinks.add(eyeBlink)
  eyeBlink.updateParameters = (model: EyeBlinkCoreModel, deltaTimeSeconds: number): void => {
    const read: ((id: unknown) => number) | undefined = model.getParameterValueById
    const write: EyeBlinkCoreModel['setParameterValueById'] = model.setParameterValueById
    if (typeof read !== 'function' || typeof write !== 'function') {
      updateParameters.call(eyeBlink, model, deltaTimeSeconds)
      return
    }

    const shapes: Map<unknown, number> = new Map<unknown, number>()
    const ownsWriter: boolean = Object.prototype.hasOwnProperty.call(model, 'setParameterValueById')
    model.setParameterValueById = (id: unknown, value: number, weight?: number): unknown => {
      let shape: number | undefined = shapes.get(id)
      if (shape === undefined) {
        shape = read.call(model, id)
        shapes.set(id, shape)
      }
      return write.call(model, id, value * shape, weight)
    }
    try {
      updateParameters.call(eyeBlink, model, deltaTimeSeconds)
    } finally {
      if (ownsWriter) model.setParameterValueById = write
      else delete model.setParameterValueById
    }
  }
}
