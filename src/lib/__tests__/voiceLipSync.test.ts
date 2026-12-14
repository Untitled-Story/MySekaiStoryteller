import assert from 'node:assert/strict'
import test from 'node:test'
import { computeVoiceLevel, smoothVoiceLip, voiceLipTarget } from '../voiceLipSync'

const FRAME_MS: number = 1000 / 60

function closeTo(actual: number, expected: number, tolerance: number = 1e-9): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not ${expected}`)
}

test('a level in the dead zone shuts the mouth, a quiet one opens it to the floor, a loud one to the top', () => {
  assert.equal(voiceLipTarget(0), 0)
  // With x = level * 1.5, x * (x + 1) ^ 1.75 is 0.0486 for a level of 0.03, under the dead zone
  assert.equal(voiceLipTarget(0.03), 0)
  // 0.0664 for 0.04 and 0.1916 for 0.1: over the dead zone and under the floor
  assert.equal(voiceLipTarget(0.04), 0.2)
  assert.equal(voiceLipTarget(0.1), 0.2)
  // 0.4748 for 0.2
  closeTo(voiceLipTarget(0.2), 0.4748, 0.001)
  // 1.3657 for 0.4, which is capped
  assert.equal(voiceLipTarget(0.4), 1)
  assert.equal(voiceLipTarget(1), 1)
})

test('a louder voice never asks for a smaller opening', () => {
  let previous: number = 0
  for (let level: number = 0; level <= 0.5; level += 0.005) {
    const target: number = voiceLipTarget(level)
    assert.ok(target >= previous)
    previous = target
  }
})

test('a mouth that is nearly shut follows the voice fast, one that is open and close to it is held back', () => {
  // current < 0.1: 0.6 of the way
  closeTo(smoothVoiceLip(0, 1, FRAME_MS), 0.6)
  // open, target within 0.1: 0.2 of the way
  closeTo(smoothVoiceLip(0.5, 0.55, FRAME_MS), 0.51)
  // open, target 0.1 or more away: 0.25 of the way
  closeTo(smoothVoiceLip(0.5, 1, FRAME_MS), 0.625)
  closeTo(smoothVoiceLip(0.5, 0, FRAME_MS), 0.375)
})

test('the tiers switch at 0.1: a mouth at 0.1 is open, and 0.11 away is a big difference', () => {
  // previous = 0.1 is not under 0.1, so the open-mouth tiers apply: 0.25 of the way to a target 0.5 away
  closeTo(smoothVoiceLip(0.1, 0.6, FRAME_MS), 0.1 + 0.5 * 0.25)
  // 0.11 away goes 0.25 of the way, 0.09 away goes 0.2 of the way
  closeTo(smoothVoiceLip(0.5, 0.61, FRAME_MS), 0.5 + 0.11 * 0.25)
  closeTo(smoothVoiceLip(0.5, 0.59, FRAME_MS), 0.5 + 0.09 * 0.2)
  // a mouth just under 0.1 goes 0.6 of the way
  closeTo(smoothVoiceLip(0.09, 1, FRAME_MS), 0.09 + 0.91 * 0.6)
})

test('the mouth stays put for no time and reaches the target after a long one', () => {
  assert.equal(smoothVoiceLip(0.5, 1, 0), 0.5)
  assert.equal(smoothVoiceLip(0.5, 1, -5), 0.5)
  closeTo(smoothVoiceLip(0.5, 1, 5000), 1, 1e-6)
})

test('the mouth moves the same on displays of different refresh rates', () => {
  const follow = (stepMs: number): number => {
    let open: number = 0.5
    for (let elapsed: number = 0; elapsed < 200 - 1e-6; elapsed += stepMs) {
      open = smoothVoiceLip(open, 1, stepMs)
    }
    return open
  }
  closeTo(follow(1000 / 60), follow(1000 / 144), 0.03)
  closeTo(follow(1000 / 60), follow(1000 / 30), 0.03)
})

test('the voice level is the RMS of the window that ends at the time asked for', () => {
  assert.equal(computeVoiceLevel(new Float32Array(1024), 48000, 0.01), 0)
  closeTo(computeVoiceLevel(new Float32Array(1024).fill(0.5), 48000, 0.01), 0.5)

  // Silence for 1024 samples, then a loud second half: only the last 512 samples count at the end
  const samples: Float32Array = new Float32Array(2048)
  samples.fill(1, 1536)
  closeTo(computeVoiceLevel(samples, 48000, 2048 / 48000), 1)
  assert.equal(computeVoiceLevel(samples, 48000, 1024 / 48000), 0)
  // Past the end of the samples it reads the end
  closeTo(computeVoiceLevel(samples, 48000, 10), 1)
})

test('an empty buffer, an invalid rate and a negative time read as silence', () => {
  assert.equal(computeVoiceLevel(new Float32Array(0), 48000, 1), 0)
  assert.equal(computeVoiceLevel(new Float32Array(10).fill(1), 0, 1), 0)
  assert.equal(computeVoiceLevel(new Float32Array(10).fill(1), 48000, -1), 0)
})
