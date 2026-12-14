import assert from 'node:assert/strict'
import test from 'node:test'
import { driveMouth } from '../mouthLayer'
import { createAnalyserLevelReader, startVoiceLipSync } from '../voiceLipSync'
import { createFakeMouthModel, type FakeMouthModel } from './fakeMouthModel'

const FRAME_MS: number = 1000 / 60
const OPEN: string = 'id:ParamMouthOpenY'

// Plays `frames` frames of 1/60 s and returns the opening the last one asked for.
function play(model: FakeMouthModel, clock: { nowMs: number }, frames: number): number {
  for (let i: number = 0; i < frames; i += 1) {
    clock.nowMs += FRAME_MS
    model.frame()
  }
  return model.added.get(OPEN) ?? 0
}

test('a loud voice (level 0.6) opens the mouth wide, and it closes and lets go after the voice', () => {
  const model: FakeMouthModel = createFakeMouthModel()
  const clock: { nowMs: number } = { nowMs: 0 }
  const lipSync = startVoiceLipSync(
    model,
    (): number => 0.6,
    (): number => clock.nowMs
  )

  assert.ok(play(model, clock, 30) > 0.95)

  lipSync.finish()
  assert.ok(play(model, clock, 1) < 0.95)
  play(model, clock, 60)
  assert.equal(model.added.size, 0)
})

test('a quiet voice opens the mouth to the floor and silence leaves it shut', () => {
  const model: FakeMouthModel = createFakeMouthModel()
  const clock: { nowMs: number } = { nowMs: 0 }
  let level: number = 0.1
  startVoiceLipSync(
    model,
    (): number => level,
    (): number => clock.nowMs
  )

  const quiet: number = play(model, clock, 60)
  assert.ok(quiet > 0.19 && quiet < 0.21)

  level = 0
  assert.ok(play(model, clock, 120) < 0.001)
})

test('the mouth follows the voice over a few frames, not at once', () => {
  const model: FakeMouthModel = createFakeMouthModel()
  const clock: { nowMs: number } = { nowMs: 0 }
  startVoiceLipSync(
    model,
    (): number => 0.6,
    (): number => clock.nowMs
  )

  const first: number = play(model, clock, 1)
  assert.ok(first > 0.5 && first < 0.7)
})

test('taking over the mouth turns off the engine lip sync', () => {
  const voiceModel: FakeMouthModel = createFakeMouthModel()
  startVoiceLipSync(
    voiceModel,
    (): number => 0,
    (): number => 0
  )
  assert.equal(voiceModel.lipSync, false)

  const stillModel: FakeMouthModel = createFakeMouthModel()
  assert.ok(driveMouth(stillModel, null))
  assert.equal(stillModel.lipSync, false)
  stillModel.frame()
  assert.equal(stillModel.added.size, 0)
})

test('a model without the parameter API is left alone', () => {
  assert.equal(driveMouth({}, null), undefined)
  assert.doesNotThrow(() =>
    startVoiceLipSync(
      {},
      (): number => 1,
      (): number => 0
    ).finish()
  )
})

test('a new source replaces the one before it, and the stop of the old one does not stop the new one', () => {
  const model: FakeMouthModel = createFakeMouthModel()
  const stopFirst = driveMouth(model, (): { open: number; form: number } => ({
    open: 0.3,
    form: 0
  }))
  const stopSecond = driveMouth(model, (): { open: number; form: number } => ({
    open: 0.6,
    form: 0
  }))

  stopFirst?.()
  model.frame()
  assert.equal(model.added.get(OPEN), 0.6)

  stopSecond?.()
  model.frame()
  assert.equal(model.added.size, 0)
})

test('the level reader gives the RMS of what the analyser hears, and 0 without one', () => {
  const model: FakeMouthModel = createFakeMouthModel()
  const read: () => number = createAnalyserLevelReader(model)
  assert.equal(read(), 0)

  model.motionManager.currentAnalyzer = {
    fftSize: 512,
    getFloatTimeDomainData: (array: Float32Array): void => {
      array.fill(0.5)
    }
  }
  assert.ok(Math.abs(read() - 0.5) < 1e-9)
})
