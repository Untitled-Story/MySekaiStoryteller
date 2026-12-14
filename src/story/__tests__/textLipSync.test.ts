import assert from 'node:assert/strict'
import test from 'node:test'
import { startTextLipSync } from '../textLipSync'

type FakeModel = {
  coreModel: { addParameterValueById: (id: unknown, value: number) => void }
  getIdSafe: (id: string) => unknown
  on: (event: 'beforeModelUpdate', listener: () => void) => unknown
  frame: () => void
  added: Map<string, number>
  listenerCount: () => number
}

// Stands in for the engine: `frame` is one update, which emits `beforeModelUpdate` and then reads what was added.
function createModel(): FakeModel {
  const listeners: Array<() => void> = []
  const added: Map<string, number> = new Map<string, number>()
  return {
    coreModel: {
      addParameterValueById: (id: unknown, value: number): void => {
        added.set(String(id), (added.get(String(id)) ?? 0) + value)
      }
    },
    getIdSafe: (id: string): unknown => `id:${id}`,
    on: (_event: 'beforeModelUpdate', listener: () => void): number => listeners.push(listener),
    frame: (): void => {
      added.clear()
      listeners.forEach((listener: () => void): void => listener())
    },
    added,
    listenerCount: (): number => listeners.length
  }
}

const TEXT: string = 'あいうえおあいうえお'

test('the mouth is added to the model while the line plays', () => {
  const model: FakeModel = createModel()
  let nowMs: number = 1000
  startTextLipSync(model, TEXT, (): number => nowMs)

  // The line starts closed, then opens to the first vowel.
  model.frame()
  assert.equal(model.added.get('id:ParamMouthOpenY') ?? 0, 0)

  nowMs = 1000 + 72
  model.frame()
  assert.ok((model.added.get('id:ParamMouthOpenY') ?? 0) > 0.3)
  assert.ok(model.added.has('id:ParamMouthForm'))
})

test('the mouth lets go by itself when the line is over, and pausing the clock holds it', () => {
  const model: FakeModel = createModel()
  let nowMs: number = 0
  startTextLipSync(model, TEXT, (): number => nowMs)

  nowMs = 72
  model.frame()
  const held: number = model.added.get('id:ParamMouthOpenY') ?? 0
  model.frame()
  assert.equal(model.added.get('id:ParamMouthOpenY'), held)

  nowMs = 60000
  model.frame()
  assert.equal(model.added.size, 0)
  model.frame()
  assert.equal(model.added.size, 0)
})

test('stopping silences the mouth, and the stop of an earlier line does not stop a later one', () => {
  const model: FakeModel = createModel()
  let nowMs: number = 0
  const stopFirst: () => void = startTextLipSync(model, TEXT, (): number => nowMs)
  const stopSecond: () => void = startTextLipSync(model, TEXT, (): number => nowMs)

  // The second line took over, so the stop of the first one must leave it playing.
  nowMs = 72
  stopFirst()
  model.frame()
  assert.ok((model.added.get('id:ParamMouthOpenY') ?? 0) > 0.3)

  stopSecond()
  model.frame()
  assert.equal(model.added.size, 0)
})

test('the engine listener is installed once per model', () => {
  const model: FakeModel = createModel()
  startTextLipSync(model, TEXT, (): number => 0)
  startTextLipSync(model, TEXT, (): number => 0)
  assert.equal(model.listenerCount(), 1)
})

test('a model without the parameter API is left alone', () => {
  const stop: () => void = startTextLipSync({}, TEXT, (): number => 0)
  assert.doesNotThrow(stop)
})
