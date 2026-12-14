/**
 * How much the voice level is scaled before it is shaped (the game's `lipSyncScale`, 1.0 for most characters
 * and 1.25 for a few). It is 1.5 here, a little above them, so ordinary speech opens the mouth further. The
 * level is the linear RMS of the last 512 samples.
 */
export const VOICE_LIP_SYNC_SCALE: number = 1.5
/** The exponent of the shaping curve (the game's `powK`). */
export const VOICE_LIP_SYNC_POWER: number = 1.75

const DEAD_ZONE: number = 0.06
const FLOOR: number = 0.2
const SMOOTHING_FRAME_MS: number = 1000 / 60
const START_THRESHOLD: number = 0.1
const SMALL_STEP: number = 0.1

/**
 * The mouth opening a voice level asks for. The level is scaled and shaped as `x * (x + 1) ^ K`, a level in
 * the dead zone shuts the mouth, a quiet level opens it to the floor so it does not flutter, and a loud one
 * stops at fully open.
 */
export function voiceLipTarget(level: number): number {
  const x: number = level * VOICE_LIP_SYNC_SCALE
  const target: number = x * Math.pow(x + 1, VOICE_LIP_SYNC_POWER)
  if (target < DEAD_ZONE) return 0
  if (target < FLOOR) return FLOOR
  return Math.min(target, 1)
}

/**
 * Moves the mouth towards its target. Which share of the way it goes in one 60 Hz frame depends on where it
 * is: a mouth that is nearly shut follows fast (0.6), one that is open and has little left to travel is held
 * back (0.2), and one that is open and has far to travel goes at 0.25. The share is carried over to the
 * length of the step, so the mouth moves the same on a 30, 60 or 144 Hz display and in the video export.
 */
export function smoothVoiceLip(previous: number, target: number, deltaMs: number): number {
  const follow: number =
    previous < START_THRESHOLD ? 0.6 : Math.abs(target - previous) < SMALL_STEP ? 0.2 : 0.25
  const kept: number = Math.pow(1 - follow, Math.max(deltaMs, 0) / SMOOTHING_FRAME_MS)
  return target * (1 - kept) + previous * kept
}

/** The linear RMS of the `windowSize` samples that end at `elapsedSeconds`. */
export function computeVoiceLevel(
  samples: Float32Array,
  sampleRate: number,
  elapsedSeconds: number,
  windowSize: number = 512
): number {
  if (samples.length === 0 || sampleRate <= 0 || elapsedSeconds < 0) return 0

  const endSample: number = Math.min(
    samples.length,
    Math.max(1, Math.round(elapsedSeconds * sampleRate))
  )
  const startSample: number = Math.max(0, endSample - windowSize)
  const count: number = endSample - startSample
  if (count <= 0) return 0

  let sumSquares: number = 0
  for (let i: number = startSample; i < endSample; i += 1) {
    sumSquares += samples[i] * samples[i]
  }
  return Math.sqrt(sumSquares / count)
}
