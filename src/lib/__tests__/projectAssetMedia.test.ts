import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fetchProjectAssetBlob,
  inspectBackgroundImageMetrics,
  isLargeBackgroundMetrics,
  isMssProtocolUrl,
  isVideoBackgroundPath,
  LARGE_BACKGROUND_WARN_BYTES,
  LARGE_BACKGROUND_WARN_DIMENSION,
  parseImageDimensionsFromHeader,
  type BackgroundImageMetrics,
  type FetchedProjectAssetBlob,
  type FetchLike
} from '../projectAssetMedia'

function makePngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(24))
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x00, 0x00, 0x00, 0x0d], 8)
  bytes.set([0x49, 0x48, 0x44, 0x52], 12)
  const view: DataView = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  return bytes
}

function makeJpegHeader(
  width: number,
  height: number,
  options: { sofMarker?: number; app1Segments?: readonly number[] } = {}
): Uint8Array<ArrayBuffer> {
  const sofMarker: number = options.sofMarker ?? 0xc0
  const app1Segments: readonly number[] = options.app1Segments ?? [2]
  const appBytes: number = app1Segments.reduce(
    (sum: number, payloadLen: number): number => sum + 4 + payloadLen,
    0
  )
  const totalBytes: number = 2 + appBytes + 13
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(totalBytes))
  let offset: number = 0
  // SOI
  bytes[offset++] = 0xff
  bytes[offset++] = 0xd8
  // APP1 segments
  for (const payloadLen of app1Segments) {
    const segmentLength: number = payloadLen + 2
    bytes[offset++] = 0xff
    bytes[offset++] = 0xe1
    bytes[offset++] = (segmentLength >> 8) & 0xff
    bytes[offset++] = segmentLength & 0xff
    offset += payloadLen
  }
  // SOF0 / SOF2 (length 11)
  bytes[offset++] = 0xff
  bytes[offset++] = sofMarker
  bytes[offset++] = 0x00
  bytes[offset++] = 0x0b
  bytes[offset++] = 0x08
  bytes[offset++] = (height >> 8) & 0xff
  bytes[offset++] = height & 0xff
  bytes[offset++] = (width >> 8) & 0xff
  bytes[offset++] = width & 0xff
  bytes[offset++] = 0x03
  bytes[offset++] = 0x01
  bytes[offset++] = 0x11
  bytes[offset++] = 0x00
  return bytes
}

function makeWebpVp8xHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(30))
  bytes.set([0x52, 0x49, 0x46, 0x46], 0) // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8) // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x58], 12) // VP8X
  const w: number = width - 1
  const h: number = height - 1
  bytes[24] = w & 0xff
  bytes[25] = (w >> 8) & 0xff
  bytes[26] = (w >> 16) & 0xff
  bytes[27] = h & 0xff
  bytes[28] = (h >> 8) & 0xff
  bytes[29] = (h >> 16) & 0xff
  return bytes
}

function makeWebpVp8Header(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(30))
  bytes.set([0x52, 0x49, 0x46, 0x46], 0) // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8) // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x20], 12) // "VP8 "
  bytes.set([0x9d, 0x01, 0x2a], 23) // keyframe start code
  bytes[26] = width & 0xff
  bytes[27] = (width >> 8) & 0x3f
  bytes[28] = height & 0xff
  bytes[29] = (height >> 8) & 0x3f
  return bytes
}

function makeWebpVp8lHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  // Exact 25-byte minimal VP8L header to verify <30 byte length handling
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(25))
  bytes.set([0x52, 0x49, 0x46, 0x46], 0) // RIFF
  bytes.set([0x57, 0x45, 0x42, 0x50], 8) // WEBP
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12) // VP8L
  bytes[20] = 0x2f
  const w: number = width - 1
  const h: number = height - 1
  bytes[21] = w & 0xff
  bytes[22] = ((w >> 8) & 0x3f) | ((h & 0x03) << 6)
  bytes[23] = (h >> 2) & 0xff
  bytes[24] = (h >> 10) & 0x0f
  return bytes
}

function createRangeMockFetch(
  payload: Uint8Array<ArrayBuffer>,
  contentType: string
): {
  fetchImpl: FetchLike
  ranges: string[]
} {
  const ranges: string[] = []

  const fetchImpl: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    const method: string = (init?.method ?? 'GET').toUpperCase()
    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Length': String(payload.byteLength),
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes'
        }
      })
    }

    const headers: Headers = new Headers(init?.headers)
    const rangeHeader: string | null = headers.get('Range')
    if (rangeHeader) {
      ranges.push(rangeHeader)
      const match: RegExpMatchArray | null = /^bytes=(\d+)-(\d+)$/.exec(rangeHeader)
      if (match) {
        const start: number = Number.parseInt(match[1], 10)
        const end: number = Math.min(Number.parseInt(match[2], 10), payload.byteLength - 1)
        const slice: Uint8Array<ArrayBuffer> = payload.subarray(start, end + 1)
        return new Response(slice, {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(slice.byteLength),
            'Content-Range': `bytes ${start}-${end}/${payload.byteLength}`,
            'Accept-Ranges': 'bytes'
          }
        })
      }
    }

    return new Response(payload, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(payload.byteLength)
      }
    })
  }

  return { fetchImpl, ranges }
}

test('isMssProtocolUrl recognizes desktop and mobile mss URLs', (): void => {
  assert.equal(isMssProtocolUrl('mss://localhost/Users/test/bg.png'), true)
  assert.equal(isMssProtocolUrl('http://mss.localhost/D%3A/projects/bg.png'), true)
  assert.equal(isMssProtocolUrl('https://mss.localhost/storage/bg.png'), true)
  assert.equal(isMssProtocolUrl('http://tauri.localhost/assets/ui.svg'), false)
  assert.equal(isMssProtocolUrl('blob:http://tauri.localhost/abc'), false)
  assert.equal(isMssProtocolUrl('not a url'), false)
})

test('fetchProjectAssetBlob downloads in Range chunks and reassembles exact bytes', async (): Promise<void> => {
  const payload: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(25))
  for (let index: number = 0; index < payload.length; index += 1) {
    payload[index] = index * 7
  }
  const { fetchImpl, ranges } = createRangeMockFetch(payload, 'image/png')

  const result: FetchedProjectAssetBlob = await fetchProjectAssetBlob(
    'http://mss.localhost/D%3A/35.png',
    { fetchImpl, chunkBytes: 10 }
  )

  assert.deepEqual(ranges, ['bytes=0-9', 'bytes=10-19', 'bytes=20-24'])
  assert.equal(result.size, 25)
  assert.equal(result.contentType, 'image/png')
  const actual: Uint8Array = new Uint8Array(await result.blob.arrayBuffer())
  assert.deepEqual(actual, payload)
})

test('fetchProjectAssetBlob discards partial chunks when a later range returns 200 OK', async (): Promise<void> => {
  const payload: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(20))
  for (let index: number = 0; index < payload.length; index += 1) {
    payload[index] = index + 1
  }
  let getCount: number = 0
  const fetchImpl: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'Content-Length': '20', 'Content-Type': 'image/png', 'Accept-Ranges': 'bytes' }
      })
    }
    getCount += 1
    if (getCount === 1) {
      return new Response(payload.subarray(0, 10), {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-9/20', 'Content-Type': 'image/png' }
      })
    }
    // Second request ignores Range and returns full 200 OK body.
    return new Response(payload, { status: 200, headers: { 'Content-Type': 'image/png' } })
  }

  const result: FetchedProjectAssetBlob = await fetchProjectAssetBlob(
    'http://mss.localhost/D%3A/bg.png',
    { fetchImpl, chunkBytes: 10 }
  )

  assert.equal(result.size, 20)
  const actual: Uint8Array = new Uint8Array(await result.blob.arrayBuffer())
  assert.deepEqual(actual, payload)
})

test('fetchProjectAssetBlob rejects Content-Range total mismatch when file changes mid-transfer', async (): Promise<void> => {
  const chunk: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(10))
  const fetchImpl: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'Content-Length': '20', 'Content-Type': 'image/png', 'Accept-Ranges': 'bytes' }
      })
    }
    return new Response(chunk, {
      status: 206,
      headers: { 'Content-Range': 'bytes 0-9/30', 'Content-Type': 'image/png' }
    })
  }

  await assert.rejects(
    (): Promise<FetchedProjectAssetBlob> =>
      fetchProjectAssetBlob('http://mss.localhost/D%3A/bg.png', { fetchImpl, chunkBytes: 10 }),
    /total size changed/
  )
})

test('fetchProjectAssetBlob falls back to plain GET when Accept-Ranges is absent', async (): Promise<void> => {
  const payload: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(8))
  payload.set([1, 2, 3, 4, 5, 6, 7, 8])
  const fetchImpl: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'Content-Length': '8', 'Content-Type': 'image/png' }
      })
    }
    return new Response(payload, { status: 200, headers: { 'Content-Type': 'image/png' } })
  }

  const result: FetchedProjectAssetBlob = await fetchProjectAssetBlob(
    'http://mss.localhost/D%3A/plain.png',
    { fetchImpl }
  )
  assert.equal(result.size, 8)
})

test('fetchProjectAssetBlob fails cleanly on non-OK HEAD response', async (): Promise<void> => {
  const fetchImpl: FetchLike = async (): Promise<Response> =>
    new Response('Not found', { status: 404 })

  await assert.rejects(
    (): Promise<FetchedProjectAssetBlob> =>
      fetchProjectAssetBlob('http://mss.localhost/D%3A/missing.png', { fetchImpl }),
    /HTTP 404/
  )
})

test('parseImageDimensionsFromHeader parses PNG, JPEG (SOF0/SOF2), and WebP (VP8X/VP8/VP8L)', (): void => {
  assert.deepEqual(parseImageDimensionsFromHeader(makePngHeader(7123, 4749)), {
    width: 7123,
    height: 4749
  })
  assert.deepEqual(parseImageDimensionsFromHeader(makeJpegHeader(2560, 1440)), {
    width: 2560,
    height: 1440
  })
  assert.deepEqual(
    parseImageDimensionsFromHeader(makeJpegHeader(4096, 2160, { sofMarker: 0xc2 })),
    {
      width: 4096,
      height: 2160
    }
  )
  assert.deepEqual(parseImageDimensionsFromHeader(makeWebpVp8xHeader(3840, 2160)), {
    width: 3840,
    height: 2160
  })
  assert.deepEqual(parseImageDimensionsFromHeader(makeWebpVp8Header(1920, 1080)), {
    width: 1920,
    height: 1080
  })
  assert.deepEqual(parseImageDimensionsFromHeader(makeWebpVp8lHeader(5120, 2880)), {
    width: 5120,
    height: 2880
  })
  // Truncated / malformed inputs
  assert.equal(parseImageDimensionsFromHeader(new Uint8Array([1, 2, 3, 4])), null)
  assert.equal(parseImageDimensionsFromHeader(makePngHeader(0, 100)), null)
  assert.equal(
    parseImageDimensionsFromHeader(
      new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x05, 0x08, 0x00])
    ),
    null
  )
})

test('inspectBackgroundImageMetrics flags large PNG via HEAD and Range header probe', async (): Promise<void> => {
  const pngHeader: Uint8Array<ArrayBuffer> = makePngHeader(7123, 4749)
  const fakeSize: number = 53_370_169

  const fetchImpl: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if ((init?.method ?? 'GET').toUpperCase() === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'Content-Length': String(fakeSize),
          'Content-Type': 'image/png',
          'Accept-Ranges': 'bytes'
        }
      })
    }
    return new Response(pngHeader, {
      status: 206,
      headers: {
        'Content-Type': 'image/png',
        'Content-Range': `bytes 0-${pngHeader.byteLength - 1}/${fakeSize}`
      }
    })
  }

  const metrics: BackgroundImageMetrics | null = await inspectBackgroundImageMetrics(
    'http://mss.localhost/D%3A/35.png',
    { fetchImpl }
  )

  assert.deepEqual(metrics, {
    sizeBytes: fakeSize,
    dimensions: { width: 7123, height: 4749 },
    isLarge: true
  })
})

test('inspectBackgroundImageMetrics follows Range hops past oversized JPEG APP1 metadata', async (): Promise<void> => {
  // Build a JPEG with two 40,000-byte APP1 segments (~80 KiB) so SOF0 sits past the initial 64 KiB probe.
  const jpeg: Uint8Array<ArrayBuffer> = makeJpegHeader(6000, 4000, {
    app1Segments: [40_000, 40_000]
  })
  const { fetchImpl, ranges } = createRangeMockFetch(jpeg, 'image/jpeg')

  const metrics: BackgroundImageMetrics | null = await inspectBackgroundImageMetrics(
    'http://mss.localhost/D%3A/camera.jpg',
    { fetchImpl }
  )

  assert.equal(ranges.length, 2)
  assert.deepEqual(metrics, {
    sizeBytes: jpeg.byteLength,
    dimensions: { width: 6000, height: 4000 },
    isLarge: true
  })
})

test('inspectBackgroundImageMetrics skips Range GET on non-2xx HEAD or 0-byte file', async (): Promise<void> => {
  let getCalled: boolean = false
  const notFoundFetch: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if ((init?.method ?? 'GET').toUpperCase() !== 'HEAD') getCalled = true
    return new Response(null, { status: 404 })
  }
  assert.equal(
    await inspectBackgroundImageMetrics('http://mss.localhost/D%3A/nope.png', {
      fetchImpl: notFoundFetch
    }),
    null
  )
  assert.equal(getCalled, false)

  const emptyFetch: FetchLike = async (
    _input: RequestInfo | URL,
    init?: RequestInit
  ): Promise<Response> => {
    if ((init?.method ?? 'GET').toUpperCase() !== 'HEAD') getCalled = true
    return new Response(null, { status: 200, headers: { 'Content-Length': '0' } })
  }
  assert.deepEqual(
    await inspectBackgroundImageMetrics('http://mss.localhost/D%3A/empty.png', {
      fetchImpl: emptyFetch
    }),
    { sizeBytes: 0, dimensions: null, isLarge: false }
  )
  assert.equal(getCalled, false)
})

test('isLargeBackgroundMetrics enforces byte size and dimension thresholds', (): void => {
  assert.equal(
    isLargeBackgroundMetrics(LARGE_BACKGROUND_WARN_BYTES, {
      width: LARGE_BACKGROUND_WARN_DIMENSION,
      height: LARGE_BACKGROUND_WARN_DIMENSION
    }),
    false
  )
  assert.equal(
    isLargeBackgroundMetrics(LARGE_BACKGROUND_WARN_BYTES + 1, { width: 1920, height: 1080 }),
    true
  )
  assert.equal(
    isLargeBackgroundMetrics(500_000, {
      width: LARGE_BACKGROUND_WARN_DIMENSION + 1,
      height: 1080
    }),
    true
  )
  assert.equal(isLargeBackgroundMetrics(null, null), false)
})

test('isVideoBackgroundPath recognizes mp4 and webm paths and URLs', (): void => {
  assert.equal(isVideoBackgroundPath('assets/backgrounds/stage.mp4'), true)
  assert.equal(isVideoBackgroundPath('assets/backgrounds/scene#1.mp4'), true)
  assert.equal(isVideoBackgroundPath('assets/backgrounds/stage.WEBM'), true)
  assert.equal(isVideoBackgroundPath('mss://localhost/project/assets/backgrounds/bg.mp4?v=1'), true)
  assert.equal(isVideoBackgroundPath('http://mss.localhost/D%3A/bg.webm#t=0'), true)
  assert.equal(isVideoBackgroundPath('assets/backgrounds/stage.png'), false)
  assert.equal(isVideoBackgroundPath('assets/backgrounds/stage.webp'), false)
  assert.equal(isVideoBackgroundPath(''), false)
})

test('inspectBackgroundImageMetrics skips probing video backgrounds', async (): Promise<void> => {
  let called: boolean = false
  const spyFetch: FetchLike = async (): Promise<Response> => {
    called = true
    return new Response(null, { status: 200 })
  }
  const metrics: BackgroundImageMetrics | null = await inspectBackgroundImageMetrics(
    'mss://localhost/project/assets/backgrounds/loop.mp4',
    { fetchImpl: spyFetch }
  )
  assert.equal(metrics, null)
  assert.equal(called, false)
})
