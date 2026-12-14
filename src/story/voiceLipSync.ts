import type { MouthPose } from '@/lib/lipSync'
import { smoothVoiceLip, voiceLipTarget } from '@/lib/voiceLipSync'
import { driveMouth, type MouthModelLike } from './mouthLayer'

const FRAME_MS: number = 1000 / 60
// The mouth has let go of the voice once it is this close to shut.
const SHUT: number = 0.01

type AnalyserLike = {
  readonly fftSize: number
  getFloatTimeDomainData(array: Float32Array<ArrayBuffer>): void
}

export type VoiceModelLike = MouthModelLike & {
  readonly motionManager?: { readonly currentAnalyzer?: AnalyserLike }
}

export type VoiceLipSync = {
  /** The voice is over: the mouth closes and then lets go. */
  finish(): void
}

/** Reads the loudness of the voice the engine is playing on the model, 0 while there is none. */
export function createAnalyserLevelReader(internalModel: VoiceModelLike): () => number {
  let buffer: Float32Array<ArrayBuffer> | null = null
  return (): number => {
    const analyser: AnalyserLike | undefined = internalModel.motionManager?.currentAnalyzer
    if (!analyser) return 0
    if (!buffer || buffer.length !== analyser.fftSize) {
      buffer = new Float32Array(new ArrayBuffer(analyser.fftSize * 4))
    }
    analyser.getFloatTimeDomainData(buffer)
    let sumSquares: number = 0
    for (const sample of buffer) sumSquares += sample * sample
    return Math.sqrt(sumSquares / buffer.length)
  }
}

/**
 * Moves the model's mouth with a voice, the way the game does it: the loudness `readLevel` gives every frame
 * is shaped into a mouth opening and smoothed. `now` is the playback clock's time in milliseconds. Call
 * `finish` when the voice has ended.
 */
export function startVoiceLipSync(
  internalModel: MouthModelLike,
  readLevel: () => number,
  now: () => number
): VoiceLipSync {
  let open: number = 0
  let lastMs: number | null = null
  let finished: boolean = false
  driveMouth(internalModel, (): MouthPose | null => {
    const nowMs: number = now()
    const deltaMs: number = lastMs === null ? FRAME_MS : nowMs - lastMs
    lastMs = nowMs
    open = smoothVoiceLip(open, finished ? 0 : voiceLipTarget(readLevel()), deltaMs)
    return finished && open < SHUT ? null : { open, form: 0 }
  })
  return {
    finish: (): void => {
      finished = true
    }
  }
}
