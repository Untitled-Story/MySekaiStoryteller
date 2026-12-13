import assert from 'node:assert/strict'
import test from 'node:test'
import { composeEyeBlinkWithEyeShape } from '../live2dEyeBlink'

type FakeCore = {
  values: Map<string, number>
  getParameterValueById: (id: string) => number
  setParameterValueById: (id: string, value: number) => void
}

function createCore(eyeOpen: number): FakeCore {
  const values: Map<string, number> = new Map<string, number>([
    ['L', eyeOpen],
    ['R', eyeOpen]
  ])
  return {
    values,
    getParameterValueById: (id: string): number => values.get(id) ?? 0,
    setParameterValueById: (id: string, value: number): void => {
      values.set(id, value)
    }
  }
}

// Writes the value the engine's blink would: the same for both eyes, whatever they were before.
function createBlink(blinkValue: number): {
  updateParameters: (model: FakeCore, dt: number) => void
} {
  return {
    updateParameters: (model: FakeCore): void => {
      model.setParameterValueById('L', blinkValue)
      model.setParameterValueById('R', blinkValue)
    }
  }
}

function runBlink(eyeOpen: number, blinkValue: number): [number, number] {
  const core: FakeCore = createCore(eyeOpen)
  const eyeBlink = createBlink(blinkValue)
  composeEyeBlinkWithEyeShape({ eyeBlink })
  eyeBlink.updateParameters(core, 0.016)
  return [core.values.get('L') ?? NaN, core.values.get('R') ?? NaN]
}

test('a blink leaves a normal eye as it was', () => {
  assert.deepEqual(runBlink(1, 1), [1, 1])
  assert.deepEqual(runBlink(1, 0.25), [0.25, 0.25])
})

test('a closed eye stays closed through the blink', () => {
  assert.deepEqual(runBlink(0, 1), [0, 0])
  assert.deepEqual(runBlink(0, 0.5), [0, 0])
})

test('a wide eye keeps its shape while idle and scales while blinking', () => {
  assert.deepEqual(runBlink(1.4, 1), [1.4, 1.4])
  assert.deepEqual(runBlink(1.4, 0.5), [0.7, 0.7])
})

test('the writer is restored after the blink and a missing blink is ignored', () => {
  const core: FakeCore = createCore(0)
  const original: FakeCore['setParameterValueById'] = core.setParameterValueById
  const eyeBlink = createBlink(1)
  composeEyeBlinkWithEyeShape({ eyeBlink })
  eyeBlink.updateParameters(core, 0.016)
  assert.equal(core.setParameterValueById, original)

  assert.doesNotThrow((): void => composeEyeBlinkWithEyeShape({}))
})

test('installing twice does not scale the blink twice', () => {
  const core: FakeCore = createCore(0.5)
  const eyeBlink = createBlink(1)
  const internalModel: { eyeBlink: typeof eyeBlink } = { eyeBlink }
  composeEyeBlinkWithEyeShape(internalModel)
  composeEyeBlinkWithEyeShape(internalModel)
  eyeBlink.updateParameters(core, 0.016)
  assert.deepEqual([core.values.get('L'), core.values.get('R')], [0.5, 0.5])
})
