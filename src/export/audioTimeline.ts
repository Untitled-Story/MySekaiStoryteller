import type { ProjectAssets } from '@/project/assets'
import { resolveVoiceUrl } from '@/story/runtime'
import { computeVoiceLevel } from '@/lib/voiceLipSync'
import { driveMouth, type MouthModelLike } from '@/story/mouthLayer'
import type { StorySpeakContext } from '@/story/types'
import { startVoiceLipSync, type VoiceLipSync } from '@/story/voiceLipSync'
import type { ExportAudioEvent } from './types'

const VOICE_VOLUME: number = 0.5
export const EXPORT_AUDIO_SAMPLE_RATE: number = 48000

type ActiveSpeech = {
  modelKey: string
  eventIndex: number
  buffer: AudioBuffer
  startMs: number
  durationMs: number
  lipSync?: VoiceLipSync
  settled: boolean
  resolve: () => void
}

export async function decodeProjectVoices(
  projectPath: string,
  assets: ProjectAssets,
  referencedVoices?: ReadonlySet<string>,
  signal?: AbortSignal
): Promise<Map<string, AudioBuffer>> {
  const voiceEntries: readonly [string, { path: string }][] = Object.entries(assets.voices).filter(
    ([voiceKey]: readonly [string, { path: string }]): boolean =>
      !referencedVoices || referencedVoices.has(voiceKey)
  )
  const result: Map<string, AudioBuffer> = new Map<string, AudioBuffer>()
  if (voiceEntries.length === 0) return result

  const decodeCtx: OfflineAudioContext = new OfflineAudioContext(2, 1, EXPORT_AUDIO_SAMPLE_RATE)
  await Promise.all(
    voiceEntries.map(async ([voiceKey]: readonly [string, { path: string }]): Promise<void> => {
      const resolved: { url: string } = resolveVoiceUrl(projectPath, assets, voiceKey)
      const response: Response = await fetch(resolved.url, { signal })
      if (!response.ok) {
        throw new Error(`Failed to load voice asset (${voiceKey}): HTTP ${response.status}`)
      }
      const arrayBuffer: ArrayBuffer = await response.arrayBuffer()
      if (signal?.aborted) {
        throw new DOMException('Video export cancelled', 'AbortError')
      }
      const decoded: AudioBuffer = await decodeCtx.decodeAudioData(arrayBuffer)
      result.set(voiceKey, decoded)
    })
  )
  return result
}

export class OfflineSpeechCoordinator {
  private readonly decodedVoices: ReadonlyMap<string, AudioBuffer>
  private readonly activeByModel: Map<string, ActiveSpeech> = new Map<string, ActiveSpeech>()
  private readonly events: ExportAudioEvent[] = []
  private readonly getElapsedTimeMs: () => number

  constructor(decodedVoices: ReadonlyMap<string, AudioBuffer>, getElapsedTimeMs: () => number) {
    this.decodedVoices = decodedVoices
    this.getElapsedTimeMs = getElapsedTimeMs
  }

  get activeCount(): number {
    return this.activeByModel.size
  }

  speak(context: StorySpeakContext): Promise<void> {
    const buffer: AudioBuffer | undefined = this.decodedVoices.get(context.voiceKey)
    if (!buffer) {
      return Promise.resolve()
    }

    const nowMs: number = this.getElapsedTimeMs()
    const existing: ActiveSpeech | undefined = this.activeByModel.get(context.modelKey)
    if (existing) {
      this.finishSpeech(existing, nowMs)
    }

    const durationMs: number = Math.max(0, buffer.duration * 1000)
    const eventIndex: number = this.events.length
    this.events.push({
      voiceKey: context.voiceKey,
      voiceUrl: context.voiceUrl,
      startMs: nowMs,
      maxDurationMs: durationMs,
      volume: VOICE_VOLUME
    })

    if (durationMs <= 0) {
      return Promise.resolve()
    }

    return new Promise<void>((resolve: () => void): void => {
      const speech: ActiveSpeech = {
        modelKey: context.modelKey,
        eventIndex,
        buffer,
        startMs: nowMs,
        durationMs,
        settled: false,
        resolve
      }

      // The voice is not played here, so the mouth is moved from the samples the way it would be from the
      // analyser of a playing voice.
      const internalModel: MouthModelLike | undefined = (
        context.model as unknown as { internalModel?: MouthModelLike }
      ).internalModel
      if (internalModel) {
        if (context.lipSync) {
          const samples: Float32Array = buffer.getChannelData(0)
          speech.lipSync = startVoiceLipSync(
            internalModel,
            (): number =>
              speech.settled
                ? 0
                : computeVoiceLevel(
                    samples,
                    buffer.sampleRate,
                    (this.getElapsedTimeMs() - speech.startMs) / 1000
                  ),
            this.getElapsedTimeMs
          )
        } else {
          driveMouth(internalModel, null)
        }
      }

      this.activeByModel.set(context.modelKey, speech)
    })
  }

  updateAt(elapsedMs: number): boolean {
    let anySettled: boolean = false
    for (const speech of [...this.activeByModel.values()]) {
      if (elapsedMs - speech.startMs >= speech.durationMs) {
        this.finishSpeech(speech, elapsedMs)
        anySettled = true
      }
    }
    return anySettled
  }

  finalizeAll(totalElapsedMs: number): readonly ExportAudioEvent[] {
    for (const speech of [...this.activeByModel.values()]) {
      this.finishSpeech(speech, totalElapsedMs)
    }
    return [...this.events]
  }

  getRecordedEvents(): readonly ExportAudioEvent[] {
    return [...this.events]
  }

  private finishSpeech(speech: ActiveSpeech, elapsedMs: number): void {
    if (speech.settled) return
    speech.settled = true
    this.activeByModel.delete(speech.modelKey)

    const actualDurationMs: number = Math.min(
      speech.durationMs,
      Math.max(0, elapsedMs - speech.startMs)
    )
    const eventRecord: ExportAudioEvent | undefined = this.events[speech.eventIndex]
    if (eventRecord) {
      eventRecord.maxDurationMs = actualDurationMs
    }

    speech.lipSync?.finish()
    speech.resolve()
  }
}

export async function mixAudioEventsToBuffer(
  events: readonly ExportAudioEvent[],
  decodedVoices: ReadonlyMap<string, AudioBuffer>,
  totalDurationMs: number,
  sampleRate: number = EXPORT_AUDIO_SAMPLE_RATE
): Promise<AudioBuffer | null> {
  if (events.length === 0 || totalDurationMs <= 0) return null

  const frameCount: number = Math.max(1, Math.ceil((totalDurationMs / 1000) * sampleRate))
  const offlineCtx: OfflineAudioContext = new OfflineAudioContext(2, frameCount, sampleRate)
  let scheduledCount: number = 0

  for (const event of events) {
    const buffer: AudioBuffer | undefined = decodedVoices.get(event.voiceKey)
    if (!buffer || event.maxDurationMs <= 0) continue

    const source: AudioBufferSourceNode = offlineCtx.createBufferSource()
    source.buffer = buffer
    const gain: GainNode = offlineCtx.createGain()
    gain.gain.value = event.volume
    source.connect(gain)
    gain.connect(offlineCtx.destination)

    const startSec: number = Math.max(0, event.startMs / 1000)
    const durationSec: number = Math.max(0.001, event.maxDurationMs / 1000)
    source.start(startSec, 0, durationSec)
    scheduledCount += 1
  }

  if (scheduledCount === 0) return null
  return offlineCtx.startRendering()
}

export function encodeAudioBufferToWav(buffer: AudioBuffer): Uint8Array {
  const channels: number = Math.min(2, Math.max(1, buffer.numberOfChannels))
  const length: number = buffer.length
  const sampleRate: number = buffer.sampleRate
  const bytesPerSample: number = 2
  const blockAlign: number = channels * bytesPerSample
  const dataSize: number = length * blockAlign
  const out: Uint8Array = new Uint8Array(44 + dataSize)
  const view: DataView = new DataView(out.buffer)

  writeAscii(out, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(out, 8, 'WAVE')
  writeAscii(out, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * blockAlign, true)
  view.setUint16(32, blockAlign, true)
  view.setUint16(34, 16, true)
  writeAscii(out, 36, 'data')
  view.setUint32(40, dataSize, true)

  const channelArrays: Float32Array[] = []
  for (let ch = 0; ch < channels; ch += 1) {
    channelArrays.push(buffer.getChannelData(ch))
  }

  let offset: number = 44
  for (let i = 0; i < length; i += 1) {
    for (let ch = 0; ch < channels; ch += 1) {
      const clamped: number = Math.max(-1, Math.min(1, channelArrays[ch][i]))
      const intSample: number =
        clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767)
      view.setInt16(offset, intSample, true)
      offset += 2
    }
  }

  return out
}

function writeAscii(target: Uint8Array, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    target[offset + i] = text.charCodeAt(i) & 0xff
  }
}
