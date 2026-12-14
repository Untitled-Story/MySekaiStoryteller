import { pinyin } from 'pinyin-pro'
import { buildMouthTrack, sampleMouthTrack, type MouthPose, type MouthTrack } from '@/lib/lipSync'
import { driveMouth, type MouthModelLike } from './mouthLayer'

const MORA_COUNT_SPREAD: number = 5

function readHan(run: string): string[] {
  return pinyin(run, { toneType: 'num', type: 'array' })
}

/** The mouth movement of a line of text, the same for playback, the editor preview and the export estimate. */
export function buildTextMouthTrack(text: string): MouthTrack {
  return buildMouthTrack(text, Infinity, readHan, MORA_COUNT_SPREAD)
}

export type TextLipSync = {
  /** How long the mouth moves, which is how long the line takes to say. */
  readonly durationMs: number
  /** Stops the mouth, for when the next line starts or the dialogue hides. */
  stop(): void
}

/**
 * Moves the model's mouth through a line of text that has no voice, at a natural speaking pace instead of the
 * pace the text is typed at. The caller waits `durationMs` for the line to be said. `now` is the playback
 * clock's time in milliseconds, so the mouth needs no task of its own: pausing holds it, the video export
 * steps it, and when the track is over it lets go by itself.
 */
export function startTextLipSync(
  internalModel: MouthModelLike,
  text: string,
  now: () => number
): TextLipSync {
  const track: MouthTrack = buildTextMouthTrack(text)
  const startMs: number = now()
  const stop: (() => void) | undefined = driveMouth(internalModel, (): MouthPose | null => {
    const elapsedMs: number = now() - startMs
    return elapsedMs >= track.durationMs ? null : sampleMouthTrack(track, elapsedMs)
  })
  // A model that cannot show the mouth has nothing to wait for.
  return stop
    ? { durationMs: track.durationMs, stop }
    : { durationMs: 0, stop: (): void => undefined }
}
