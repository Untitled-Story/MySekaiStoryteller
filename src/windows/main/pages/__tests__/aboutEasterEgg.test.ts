import assert from 'node:assert/strict'
import test from 'node:test'
import {
  advanceCornerTapState,
  advanceKonamiBuffer,
  classifyViewportTapZone,
  createInitialCornerTapState,
  KONAMI_BABA_SEQUENCE,
  type CornerTapState,
  type CornerTapStepResult,
  type KonamiStepResult,
  type TapZone
} from '../aboutEasterEgg'

test('advanceKonamiBuffer triggers on exact ↑↑↓↓←→←→BABA sequence even after noise', (): void => {
  let buffer: readonly string[] = []
  const noise: readonly string[] = ['KeyX', 'ArrowUp', 'KeyQ']
  for (const code of noise) {
    const step: KonamiStepResult = advanceKonamiBuffer(buffer, code)
    assert.equal(step.triggered, false)
    buffer = step.nextBuffer
  }

  for (let index: number = 0; index < KONAMI_BABA_SEQUENCE.length; index += 1) {
    const step: KonamiStepResult = advanceKonamiBuffer(buffer, KONAMI_BABA_SEQUENCE[index])
    const isLast: boolean = index === KONAMI_BABA_SEQUENCE.length - 1
    assert.equal(step.triggered, isLast)
    buffer = step.nextBuffer
  }

  // Buffer resets cleanly after triggering.
  assert.deepEqual(buffer, [])
})

test('advanceKonamiBuffer does not trigger on classic BA without the second BA', (): void => {
  let buffer: readonly string[] = []
  const partial: readonly string[] = KONAMI_BABA_SEQUENCE.slice(0, 10)
  for (const code of partial) {
    const step: KonamiStepResult = advanceKonamiBuffer(buffer, code)
    assert.equal(step.triggered, false)
    buffer = step.nextBuffer
  }
})

test('classifyViewportTapZone identifies all four corners and center', (): void => {
  assert.equal(classifyViewportTapZone(20, 20, 400, 800), 'top-left')
  assert.equal(classifyViewportTapZone(380, 20, 400, 800), 'top-right')
  assert.equal(classifyViewportTapZone(20, 780, 400, 800), 'bottom-left')
  assert.equal(classifyViewportTapZone(380, 780, 400, 800), 'bottom-right')
  assert.equal(classifyViewportTapZone(200, 400, 400, 800), 'center')
  // Mid-edge outside corners and center returns null.
  assert.equal(classifyViewportTapZone(200, 40, 400, 800), null)
  assert.equal(classifyViewportTapZone(0, 0, 0, 800), null)
})

test('advanceCornerTapState triggers once all four corners and center are tapped within timeout', (): void => {
  let state: CornerTapState = createInitialCornerTapState()
  const zones: readonly TapZone[] = [
    'top-left',
    'bottom-right',
    'top-right',
    'bottom-left',
    'center'
  ]

  zones.forEach((zone: TapZone, index: number): void => {
    const step: CornerTapStepResult = advanceCornerTapState(state, zone, 1000 + index * 500)
    assert.equal(step.triggered, index === zones.length - 1)
    state = step.nextState
  })

  assert.deepEqual(state, createInitialCornerTapState())
})

test('advanceCornerTapState resets visited zones after timeout', (): void => {
  let state: CornerTapState = createInitialCornerTapState()
  state = advanceCornerTapState(state, 'top-left', 1000, 3000).nextState
  state = advanceCornerTapState(state, 'top-right', 2000, 3000).nextState
  state = advanceCornerTapState(state, 'bottom-left', 2500, 3000).nextState
  state = advanceCornerTapState(state, 'bottom-right', 3000, 3000).nextState

  // Exceed timeout before tapping center -> should reset instead of triggering.
  const expiredStep: CornerTapStepResult = advanceCornerTapState(state, 'center', 7000, 3000)
  assert.equal(expiredStep.triggered, false)
  assert.deepEqual(expiredStep.nextState.visited, ['center'])
})
