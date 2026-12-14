import assert from 'node:assert/strict'
import test from 'node:test'
import { buildTextMouthTrack, startTextLipSync } from '../textLipSync'
import { createFakeMouthModel, type FakeMouthModel } from './fakeMouthModel'

const TEXT: string = 'あいうえおあいうえお'

test('the mouth is added to the model while the line plays', () => {
  const model: FakeMouthModel = createFakeMouthModel()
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
  const model: FakeMouthModel = createFakeMouthModel()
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
  const model: FakeMouthModel = createFakeMouthModel()
  let nowMs: number = 0
  const stopFirst: () => void = startTextLipSync(model, TEXT, (): number => nowMs).stop
  const stopSecond: () => void = startTextLipSync(model, TEXT, (): number => nowMs).stop

  // The second line took over, so the stop of the first one must leave it playing.
  nowMs = 72
  stopFirst()
  model.frame()
  assert.ok((model.added.get('id:ParamMouthOpenY') ?? 0) > 0.3)

  stopSecond()
  model.frame()
  assert.equal(model.added.size, 0)
})

test('the line lasts as long as the mouth moves', () => {
  const lipSync = startTextLipSync(createFakeMouthModel(), TEXT, (): number => 0)
  assert.ok(lipSync.durationMs > 1000)
  assert.equal(lipSync.durationMs, buildTextMouthTrack(TEXT).durationMs)
})

test('the engine listener is installed once per model', () => {
  const model: FakeMouthModel = createFakeMouthModel()
  startTextLipSync(model, TEXT, (): number => 0)
  startTextLipSync(model, TEXT, (): number => 0)
  assert.equal(model.listenerCount(), 1)
})

test('a model without the parameter API is left alone', () => {
  const lipSync = startTextLipSync({}, TEXT, (): number => 0)
  assert.equal(lipSync.durationMs, 0)
  assert.doesNotThrow(lipSync.stop)
})
