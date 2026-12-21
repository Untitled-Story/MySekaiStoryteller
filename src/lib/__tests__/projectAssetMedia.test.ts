import assert from 'node:assert/strict'
import test from 'node:test'
import {
  fetchProjectAssetBlob,
  inspectBackgroundImageMetrics,
  isLargeBackgroundMetrics,
  isMssProtocolUrl,
  LARGE_BACKGROUND_WARN_BYTES,
  LARGE_BACKGROUND_WARN_DIMENSION,
  parseImageDimensionsFromHeader,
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

function makeJpegHeader(width: number, height: number): Uint8Array {
  // SOI + APP0 (length 4) + SOF0 (length 11)
  const bytes: Uint8Array = new Uint8Array([
    0xff,
    0xd8,
    0xff,
    0xe0,
    0x00,
    0x04,
    0x00,
    0x00,
    0xff,
    0xc0,
    0x00,
    0x0b,
    0x08,
    (height >> 8) & 0xff,
    height & 0xff,
    (width >> 8) & 0xff,
    width & 0xff,
    0x03,
    0x01,
    0x11,
    0x00
  ])
  return bytes
}

function makeWebpVp8xHeader(width: number, height: number): Uint8Array {
  const bytes: Uint8Array = new Uint8Array(30)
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

function createRangeMockFetch(
  payload: Uint8Array<ArrayBuffer>,
  contentType: string
): {
  fetchImpl: FetchLike
  ranges: string[]
} {
  const ranges: string[] = []

  const fetchImpl: FetchLike = async (_input, init): Promise<Response> => {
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

  const result = await fetchProjectAssetBlob('http://mss.localhost/D%3A/35.png', {
    fetchImpl,
    chunkBytes: 10
  })

  assert.deepEqual(ranges, ['bytes=0-9', 'bytes=10-19', 'bytes=20-24'])
  assert.equal(result.size, 25)
  assert.equal(result.contentType, 'image/png')
  const actual: Uint8Array = new Uint8Array(await result.blob.arrayBuffer())
  assert.deepEqual(actual, payload)
})

test('fetchProjectAssetBlob fails cleanly on non-OK HEAD response', async (): Promise<void> => {
  const fetchImpl: FetchLike = async (): Promise<Response> =>
    new Response('Not found', { status: 404 })

  await assert.rejects(
    (): Promise<unknown> =>
      fetchProjectAssetBlob('http://mss.localhost/D%3A/missing.png', { fetchImpl }),
    /HTTP 404/
  )
})

test('parseImageDimensionsFromHeader parses PNG, JPEG, and WebP headers', (): void => {
  assert.deepEqual(parseImageDimensionsFromHeader(makePngHeader(7123, 4749)), {
    width: 7123,
    height: 4749
  })
  assert.deepEqual(parseImageDimensionsFromHeader(makeJpegHeader(2560, 1440)), {
    width: 2560,
    height: 1440
  })
  assert.deepEqual(parseImageDimensionsFromHeader(makeWebpVp8xHeader(3840, 2160)), {
    width: 3840,
    height: 2160
  })
  assert.equal(parseImageDimensionsFromHeader(new Uint8Array([1, 2, 3, 4])), null)
})

test('inspectBackgroundImageMetrics flags large images via HEAD and Range header probe', async (): Promise<void> => {
  const pngHeader: Uint8Array<ArrayBuffer> = makePngHeader(7123, 4749)
  const fakeSize: number = 53_370_169

  const fetchImpl: FetchLike = async (_input, init): Promise<Response> => {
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

  const metrics = await inspectBackgroundImageMetrics('http://mss.localhost/D%3A/35.png', {
    fetchImpl
  })

  assert.deepEqual(metrics, {
    sizeBytes: fakeSize,
    dimensions: { width: 7123, height: 4749 },
    isLarge: true
  })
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
