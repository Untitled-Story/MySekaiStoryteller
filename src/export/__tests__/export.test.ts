import assert from 'node:assert/strict'
import test from 'node:test'
import { OfflineSpeechCoordinator, encodeAudioBufferToWav } from '../audioTimeline'
import { estimateStoryDurationMs } from '../durationEstimator'
import {
  computeOptimalPboGroupFrames,
  computeOptimalPboSlotCount,
  rgbToBt709LimitedUv,
  rgbToBt709LimitedY
} from '../glNv12Packer'
import {
  coerceCodecsForContainer,
  computeStageFitLayout,
  computeWebCodecsCandidates,
  computeWebCodecsString,
  createDefaultExportConfig,
  normalizeEvenDimension,
  splitSubStepDeltas
} from '../presets'
import { installDequeueFallback } from '../encoderDequeueFallback'
import type { StoryData } from '@/story/schema'
import { createFakeMouthModel } from '@/story/__tests__/fakeMouthModel'
import { driveMouth } from '@/story/mouthLayer'

test('normalizeEvenDimension clamps and rounds to even pixel bounds', () => {
  assert.equal(normalizeEvenDimension(1365, 320, 7680), 1364)
  assert.equal(normalizeEvenDimension(100, 320, 7680), 320)
  assert.equal(normalizeEvenDimension(9999, 320, 7680), 7680)
  assert.equal(normalizeEvenDimension(3840, 320, 7680), 3840)
})

test('computeStageFitLayout matches 16:9 directly and letterboxes non-16:9', () => {
  const uhd = computeStageFitLayout(3840, 2160)
  assert.equal(uhd.directMatch, true)
  assert.equal(uhd.rendererResolution, 2)
  assert.equal(uhd.offsetX, 0)
  assert.equal(uhd.offsetY, 0)

  const ultrawide = computeStageFitLayout(2560, 1080)
  assert.equal(ultrawide.directMatch, false)
  assert.equal(ultrawide.rendererResolution, 1)
  assert.equal(ultrawide.renderedWidth, 1920)
  assert.equal(ultrawide.renderedHeight, 1080)
  assert.equal(ultrawide.offsetX, 320)
  assert.equal(ultrawide.offsetY, 0)

  const portrait = computeStageFitLayout(1080, 1920)
  assert.equal(portrait.directMatch, false)
  assert.equal(portrait.renderedWidth, 1080)
  assert.equal(portrait.offsetX, 0)
  assert.ok(portrait.offsetY > 0)
})

test('computeWebCodecsString picks 4K 120fps levels without under-specifying', () => {
  assert.equal(computeWebCodecsString('hevc', 3840, 2160, 120, false), 'hvc1.1.6.L156.B0')
  assert.equal(computeWebCodecsString('h264', 3840, 2160, 120, false), 'avc1.64003c')
  assert.equal(computeWebCodecsString('h264', 1920, 1080, 60, false), 'avc1.64002a')
  assert.equal(computeWebCodecsString('h264', 1920, 1080, 60, true), 'avc1.42402a')
  assert.equal(computeWebCodecsString('vp9', 3840, 2160, 120, false), 'vp09.00.52.08')
  assert.equal(computeWebCodecsString('av1', 3840, 2160, 120, false), 'av01.0.14M.08')
})

test('computeWebCodecsCandidates provides H.264 profile fallbacks for mobile/hardware encoders', () => {
  assert.deepEqual(computeWebCodecsCandidates('h264', 1920, 1080, 30, false), [
    'avc1.640028',
    'avc1.4d0028',
    'avc1.42e028',
    'avc1.420028'
  ])
  assert.deepEqual(computeWebCodecsCandidates('h264', 1920, 1080, 30, true), [
    'avc1.424028',
    'avc1.640028',
    'avc1.4d0028'
  ])
})

test('createDefaultExportConfig uses conservative 30fps default on mobile', () => {
  assert.equal(createDefaultExportConfig(256, false).fps, 60)
  assert.equal(createDefaultExportConfig(256, true).fps, 30)
})

test('splitSubStepDeltas subdivides low FPS frames under 16.67ms without drift', () => {
  const delta24: number = 1000 / 24
  const steps24: number[] = splitSubStepDeltas(delta24)
  assert.equal(steps24.length, 3)
  for (const step of steps24) {
    assert.ok(step <= 1000 / 60 + 1e-6)
  }
  const sum24: number = steps24.reduce((a: number, b: number): number => a + b, 0)
  assert.ok(Math.abs(sum24 - delta24) < 1e-9)

  const delta120: number = 1000 / 120
  const steps120: number[] = splitSubStepDeltas(delta120)
  assert.deepEqual(steps120, [delta120])
})

test('coerceCodecsForContainer enforces container compatibility and alpha support', () => {
  assert.deepEqual(coerceCodecsForContainer('webm', 'h264', 'aac', true), {
    videoCodec: 'vp9',
    audioCodec: 'opus',
    transparentAlpha: true
  })
  assert.deepEqual(coerceCodecsForContainer('mp4', 'hevc', 'aac', true), {
    videoCodec: 'hevc',
    audioCodec: 'aac',
    transparentAlpha: false
  })
})

test('BT.709 color math maps black and white to exact studio swing range', () => {
  assert.ok(Math.abs(rgbToBt709LimitedY(0, 0, 0) * 255 - 16) < 1e-6)
  assert.ok(Math.abs(rgbToBt709LimitedY(1, 1, 1) * 255 - 235) < 1e-6)
  const [uBlack, vBlack] = rgbToBt709LimitedUv(0, 0, 0)
  assert.ok(Math.abs(uBlack * 255 - 128) < 1e-6)
  assert.ok(Math.abs(vBlack * 255 - 128) < 1e-6)

  const [uWhite, vWhite] = rgbToBt709LimitedUv(1, 1, 1)
  assert.ok(Math.abs(uWhite * 255 - 128) < 1e-6)
  assert.ok(Math.abs(vWhite * 255 - 128) < 1e-6)
})

test('computeOptimalPboSlotCount scales PBO ring depth within memory budget', () => {
  const fhdNv12Bytes: number = (1920 * 1080 * 3) / 2
  const uhdNv12Bytes: number = (3840 * 2160 * 3) / 2
  const uhdRgbaBytes: number = 3840 * 2160 * 4
  const eightKNv12Bytes: number = (7680 * 4320 * 3) / 2

  assert.equal(computeOptimalPboSlotCount(fhdNv12Bytes), 32)
  assert.equal(computeOptimalPboSlotCount(uhdNv12Bytes), 32)
  assert.equal(computeOptimalPboSlotCount(uhdRgbaBytes), 12)
  assert.equal(computeOptimalPboSlotCount(eightKNv12Bytes), 7)
  assert.equal(computeOptimalPboSlotCount(100 * 1024 * 1024), 6)
  assert.equal(computeOptimalPboSlotCount(0), 6)
  assert.equal(computeOptimalPboSlotCount(-1024), 6)
  assert.equal(computeOptimalPboSlotCount(Number.NaN), 6)
})

test('computeOptimalPboGroupFrames batches frames per PBO up to IPC budget', () => {
  const fhdNv12Bytes: number = (1920 * 1080 * 3) / 2
  const uhdNv12Bytes: number = (3840 * 2160 * 3) / 2
  const uhdRgbaBytes: number = 3840 * 2160 * 4
  const eightKNv12Bytes: number = (7680 * 4320 * 3) / 2

  assert.equal(computeOptimalPboGroupFrames(fhdNv12Bytes), 8)
  assert.equal(computeOptimalPboGroupFrames(uhdNv12Bytes), 4)
  assert.equal(computeOptimalPboGroupFrames(uhdRgbaBytes), 1)
  assert.equal(computeOptimalPboGroupFrames(eightKNv12Bytes), 1)
  assert.equal(computeOptimalPboGroupFrames(uhdNv12Bytes, 25 * 1024 * 1024), 2)
  assert.equal(computeOptimalPboGroupFrames(0), 1)
  assert.equal(computeOptimalPboGroupFrames(-1), 1)
  assert.equal(computeOptimalPboGroupFrames(uhdNv12Bytes, 0), 1)
})

test('encodeAudioBufferToWav writes valid 44-byte RIFF PCM16 header and samples', () => {
  const left = new Float32Array([0, 0.5, -0.5, 1])
  const right = new Float32Array([0, -0.5, 0.5, -1])
  const mockAudioBuffer = {
    numberOfChannels: 2,
    length: 4,
    sampleRate: 48000,
    duration: 4 / 48000,
    getChannelData: (channel: number): Float32Array => (channel === 0 ? left : right)
  } as unknown as AudioBuffer

  const wav: Uint8Array = encodeAudioBufferToWav(mockAudioBuffer)
  assert.equal(wav.byteLength, 44 + 4 * 2 * 2)
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE')
  assert.equal(String.fromCharCode(...wav.slice(36, 40)), 'data')

  const view: DataView = new DataView(wav.buffer, wav.byteOffset + 44, 4 * 2 * 2)
  const samples: number[] = []
  for (let i: number = 0; i < 8; i += 1) {
    samples.push(view.getInt16(i * 2, true))
  }
  assert.deepEqual(samples, [0, 0, 16384, -16384, -16384, 16384, 32767, -32768])
})

test('estimateStoryDurationMs accounts for talk UI open, voice duration, parallel max, and hide', () => {
  const story: StoryData = {
    version: 1,
    snippets: [
      {
        type: 'Talk',
        delay: 0.5,
        data: {
          speaker: 'Ichika',
          content: 'Hi',
          voice: 'v1',
          lipSync: true
        }
      },
      {
        type: 'Parallel',
        delay: 0,
        snippets: [
          { type: 'HideTalk', delay: 0 },
          {
            type: 'ScreenFadeOut',
            delay: 0.2,
            data: { color: '#000000', duration: 0.8 }
          }
        ]
      }
    ]
  }
  const voices = new Map<string, number>([['v1', 1500]])
  // Talk: 500 delay + 200 showBg + max(2*70, 1500) = 2200
  // Parallel: max(HideTalk 200, FadeOut 200 + 800) = 1000
  // Total: 3200ms
  assert.equal(estimateStoryDurationMs(story, voices), 3200)

  // Rich-text tags and newlines must not inflate estimated typing duration
  const richStory: StoryData = {
    version: 1,
    snippets: [
      {
        type: 'Talk',
        delay: 0,
        data: {
          speaker: 'Ichika',
          content: '[color=#ff6699]Hi[/color]\n[size=1.5]![/size]',
          lipSync: true
        }
      }
    ]
  }
  // 200 showBg + 3 visible chars ('H','i','!') * 70 = 410ms
  assert.equal(estimateStoryDurationMs(richStory), 410)

  // A line a model says without a voice lasts as long as it is lip-synced, when that is longer than typing.
  const spokenStory: StoryData = {
    version: 1,
    snippets: [
      {
        type: 'Talk',
        delay: 0,
        data: { speaker: 'Ichika', content: 'Hi', model: 'ichika', lipSync: true }
      },
      { type: 'Talk', delay: 0, data: { speaker: 'Ichika', content: 'Hi', lipSync: true } }
    ]
  }
  const lipSyncMs = (): number => 1000
  const unsyncedStory: StoryData = {
    version: 1,
    snippets: [
      {
        type: 'Talk',
        delay: 0,
        data: { speaker: 'Ichika', content: 'Hi', model: 'ichika', lipSync: false }
      }
    ]
  }
  // A line with lip sync turned off does not wait for the mouth
  assert.equal(estimateStoryDurationMs(unsyncedStory, undefined, lipSyncMs), 200 + 140)
  // 200 showBg + max(2*70, 1000) for the line with a model, then 2*70 for the line without one
  assert.equal(estimateStoryDurationMs(spokenStory, undefined, lipSyncMs), 200 + 1000 + 140)
  assert.equal(estimateStoryDurationMs(spokenStory), 200 + 140 + 140)

  // Pathological unmatched closing tags must stay linear-time and preserve literal text
  const unmatchedContent: string = `${'[color=#fff]'.repeat(10000)}${'[/size]'.repeat(10000)}`
  const unmatchedStory: StoryData = {
    version: 1,
    snippets: [
      {
        type: 'Talk',
        delay: 0,
        data: {
          speaker: 'Ichika',
          content: unmatchedContent,
          lipSync: true
        }
      }
    ]
  }
  // 10000 literal '[/size]' tokens = 70000 chars * 70ms + 200ms showBg
  assert.equal(estimateStoryDurationMs(unmatchedStory), 200 + 70000 * 70)
})

test('OfflineSpeechCoordinator tracks activeCount, settles on duration, and moves the mouth from the samples', async () => {
  let elapsedMs: number = 0
  const samples = new Float32Array(48000).fill(0.6)
  const mockBuffer = {
    numberOfChannels: 1,
    length: samples.length,
    sampleRate: 48000,
    duration: 1.0,
    getChannelData: (): Float32Array => samples
  } as unknown as AudioBuffer

  const mockModel = createFakeMouthModel()
  const coordinator = new OfflineSpeechCoordinator(
    new Map([['v1', mockBuffer]]),
    (): number => elapsedMs
  )
  assert.equal(coordinator.activeCount, 0)

  let resolved: boolean = false
  const speakPromise = coordinator
    .speak({
      model: { internalModel: mockModel } as never,
      modelKey: 'm1',
      voiceKey: 'v1',
      voiceUrl: 'mss://v1',
      lipSync: true
    })
    .then((): void => {
      resolved = true
    })

  assert.equal(coordinator.activeCount, 1)
  // The export moves the mouth itself, so the engine's lip sync has to stay off.
  assert.equal(mockModel.lipSync, false)

  // A loud voice (RMS 0.6) opens the mouth wide, and the mouth follows it over a few frames.
  for (let i: number = 0; i < 20; i += 1) {
    elapsedMs += 1000 / 60
    assert.equal(coordinator.updateAt(elapsedMs), false)
    mockModel.frame()
  }
  assert.equal(coordinator.activeCount, 1)
  assert.ok((mockModel.added.get('id:ParamMouthOpenY') ?? 0) > 0.9)

  // Advance to speech end
  elapsedMs = 1000
  assert.equal(coordinator.updateAt(elapsedMs), true)
  assert.equal(coordinator.activeCount, 0)
  await speakPromise
  assert.equal(resolved, true)

  // The mouth closes after the voice and then lets go.
  for (let i: number = 0; i < 40; i += 1) {
    elapsedMs += 1000 / 60
    mockModel.frame()
  }
  assert.equal(mockModel.added.size, 0)
})

test('OfflineSpeechCoordinator leaves the mouth still when lip sync is off for the line', async () => {
  let elapsedMs: number = 0
  const samples = new Float32Array(48000).fill(0.6)
  const mockBuffer = {
    numberOfChannels: 1,
    length: samples.length,
    sampleRate: 48000,
    duration: 1.0,
    getChannelData: (): Float32Array => samples
  } as unknown as AudioBuffer

  const mockModel = createFakeMouthModel()
  // Something is moving the mouth when the line starts, as the line before it would.
  driveMouth(mockModel, (): { open: number; form: number } => ({ open: 0.5, form: 0 }))
  const coordinator = new OfflineSpeechCoordinator(
    new Map([['v1', mockBuffer]]),
    (): number => elapsedMs
  )
  void coordinator.speak({
    model: { internalModel: mockModel } as never,
    modelKey: 'm1',
    voiceKey: 'v1',
    voiceUrl: 'mss://v1',
    lipSync: false
  })

  elapsedMs = 500
  coordinator.updateAt(elapsedMs)
  mockModel.frame()
  assert.equal(mockModel.lipSync, false)
  assert.equal(mockModel.added.size, 0)
})

test('the dequeue fallback fires once the encoder queue shrinks', async () => {
  class FakeEncoder {
    encodeQueueSize: number = 5
    state: string = 'configured'
  }
  installDequeueFallback(FakeEncoder.prototype)
  const encoder: FakeEncoder = new FakeEncoder()
  const target: EventTarget = encoder as unknown as EventTarget

  const dequeued: Promise<string> = new Promise<string>((resolve: (type: string) => void): void => {
    target.addEventListener('dequeue', (event: Event): void => resolve(event.type), { once: true })
  })
  let settled: boolean = false
  void dequeued.then((): void => {
    settled = true
  })

  await new Promise<void>((resolve: () => void): void => {
    setTimeout(resolve, 30)
  })
  assert.equal(settled, false)

  encoder.encodeQueueSize = 4
  assert.equal(await dequeued, 'dequeue')
})

test('the dequeue fallback also fires when the encoder closes', async () => {
  class FakeEncoder {
    encodeQueueSize: number = 5
    state: string = 'configured'
  }
  installDequeueFallback(FakeEncoder.prototype)
  const encoder: FakeEncoder = new FakeEncoder()
  const target: EventTarget = encoder as unknown as EventTarget

  const dequeued: Promise<string> = new Promise<string>((resolve: (type: string) => void): void => {
    target.addEventListener('dequeue', (event: Event): void => resolve(event.type), { once: true })
  })
  encoder.state = 'closed'
  assert.equal(await dequeued, 'dequeue')
})
