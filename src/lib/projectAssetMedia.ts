/** Matches `MAX_RANGE_RESPONSE_BYTES` in `src-tauri/src/protocol.rs`. */
export const DEFAULT_RANGE_CHUNK_BYTES: number = 8 * 1024 * 1024

/** Header prefix size fetched to read PNG / JPEG / WebP dimensions without downloading the whole file. */
const HEADER_PROBE_BYTES: number = 64 * 1024

/** Background images above either threshold trigger a non-blocking performance warning on import. */
export const LARGE_BACKGROUND_WARN_BYTES: number = 10 * 1024 * 1024
export const LARGE_BACKGROUND_WARN_DIMENSION: number = 4096

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type FetchProjectAssetBlobOptions = {
  fetchImpl?: FetchLike
  chunkBytes?: number
  signal?: AbortSignal
}

export type FetchedProjectAssetBlob = {
  blob: Blob
  size: number
  contentType: string
}

export type ImageDimensions = {
  width: number
  height: number
}

export type BackgroundImageMetrics = {
  sizeBytes: number | null
  dimensions: ImageDimensions | null
  isLarge: boolean
}

export type InspectBackgroundImageOptions = {
  fetchImpl?: FetchLike
  signal?: AbortSignal
}

export function isMssProtocolUrl(url: string): boolean {
  try {
    const parsed: URL = new URL(url)
    return parsed.protocol === 'mss:' || parsed.hostname === 'mss.localhost'
  } catch {
    return false
  }
}

/**
 * Downloads a local `mss://` asset in `Range` chunks (default 8 MiB each) and assembles a `Blob`.
 *
 * Windows WebView2 can abort single large custom-protocol responses (`WebResourceRequested` ->
 * `CreateWebResourceResponse`), surfacing as `TypeError: Failed to fetch`. Chunked range requests
 * stay within `protocol.rs`'s 8 MiB slice cap.
 */
export async function fetchProjectAssetBlob(
  url: string,
  options: FetchProjectAssetBlobOptions = {}
): Promise<FetchedProjectAssetBlob> {
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch
  const chunkBytes: number = Math.max(1, options.chunkBytes ?? DEFAULT_RANGE_CHUNK_BYTES)
  const signal: AbortSignal | undefined = options.signal

  const headResponse: Response = await fetchImpl(url, { method: 'HEAD', signal })
  if (!headResponse.ok) {
    throw new Error(`HEAD ${url} failed with HTTP ${headResponse.status}`)
  }

  const totalLength: number | null = parseContentLength(headResponse.headers.get('content-length'))
  const contentType: string = headResponse.headers.get('content-type') ?? 'application/octet-stream'
  const acceptRanges: string = (headResponse.headers.get('accept-ranges') ?? '').toLowerCase()

  if (totalLength === null || totalLength === 0 || !acceptRanges.includes('bytes')) {
    const response: Response = await fetchImpl(url, { method: 'GET', signal })
    if (!response.ok) {
      throw new Error(`GET ${url} failed with HTTP ${response.status}`)
    }
    const blob: Blob = await response.blob()
    return {
      blob,
      size: blob.size,
      contentType: response.headers.get('content-type') ?? contentType
    }
  }

  const chunks: ArrayBuffer[] = []
  let offset: number = 0

  while (offset < totalLength) {
    const end: number = Math.min(offset + chunkBytes - 1, totalLength - 1)
    const response: Response = await fetchImpl(url, {
      method: 'GET',
      headers: { Range: `bytes=${offset}-${end}` },
      signal
    })

    if (response.status !== 206 && response.status !== 200) {
      throw new Error(`Range GET ${url} (${offset}-${end}) failed with HTTP ${response.status}`)
    }

    const buffer: ArrayBuffer = await response.arrayBuffer()
    if (buffer.byteLength === 0) {
      throw new Error(`Range GET ${url} (${offset}-${end}) returned an empty body`)
    }

    chunks.push(buffer)
    offset += buffer.byteLength

    if (response.status === 200) {
      break
    }
  }

  const blob: Blob = new Blob(chunks, { type: contentType })
  return {
    blob,
    size: blob.size,
    contentType
  }
}

export function isLargeBackgroundMetrics(
  sizeBytes: number | null,
  dimensions: ImageDimensions | null
): boolean {
  if (sizeBytes !== null && sizeBytes > LARGE_BACKGROUND_WARN_BYTES) {
    return true
  }
  if (
    dimensions !== null &&
    Math.max(dimensions.width, dimensions.height) > LARGE_BACKGROUND_WARN_DIMENSION
  ) {
    return true
  }
  return false
}

/**
 * Inspects a background asset's byte size and pixel dimensions using a `HEAD` request plus a small
 * `Range` header probe (64 KiB) so large files are never downloaded in full just to check warnings.
 */
export async function inspectBackgroundImageMetrics(
  url: string,
  options: InspectBackgroundImageOptions = {}
): Promise<BackgroundImageMetrics | null> {
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch
  const signal: AbortSignal | undefined = options.signal

  let sizeBytes: number | null = null
  try {
    const headResponse: Response = await fetchImpl(url, { method: 'HEAD', signal })
    if (headResponse.ok) {
      sizeBytes = parseContentLength(headResponse.headers.get('content-length'))
    }
  } catch {
    return null
  }

  let dimensions: ImageDimensions | null = null
  try {
    const probeEnd: number =
      sizeBytes !== null && sizeBytes > 0
        ? Math.min(HEADER_PROBE_BYTES - 1, sizeBytes - 1)
        : HEADER_PROBE_BYTES - 1
    const probeResponse: Response = await fetchImpl(url, {
      method: 'GET',
      headers: { Range: `bytes=0-${probeEnd}` },
      signal
    })
    if (probeResponse.status === 206 || probeResponse.status === 200) {
      const buffer: ArrayBuffer = await probeResponse.arrayBuffer()
      dimensions = parseImageDimensionsFromHeader(new Uint8Array(buffer))
    }
  } catch {
    // Dimensions are optional; size alone is still enough to warn on oversized files.
  }

  if (sizeBytes === null && dimensions === null) {
    return null
  }

  return {
    sizeBytes,
    dimensions,
    isLarge: isLargeBackgroundMetrics(sizeBytes, dimensions)
  }
}

/** Parses width and height from PNG, JPEG, or WebP header bytes. */
export function parseImageDimensionsFromHeader(bytes: Uint8Array): ImageDimensions | null {
  return (
    parsePngDimensions(bytes) ?? parseWebpDimensions(bytes) ?? parseJpegDimensions(bytes) ?? null
  )
}

function parseContentLength(header: string | null): number | null {
  if (!header) return null
  const parsed: number = Number.parseInt(header.trim(), 10)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  return parsed
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return (bytes[offset] << 8) | bytes[offset + 1]
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8)
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  )
}

function parsePngDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 24) return null
  // PNG signature (8 bytes) + IHDR length (4 bytes) + "IHDR" (4 bytes)
  if (
    bytes[0] !== 0x89 ||
    bytes[1] !== 0x50 ||
    bytes[2] !== 0x4e ||
    bytes[3] !== 0x47 ||
    bytes[4] !== 0x0d ||
    bytes[5] !== 0x0a ||
    bytes[6] !== 0x1a ||
    bytes[7] !== 0x0a ||
    bytes[12] !== 0x49 ||
    bytes[13] !== 0x48 ||
    bytes[14] !== 0x44 ||
    bytes[15] !== 0x52
  ) {
    return null
  }
  const width: number = readUint32BE(bytes, 16)
  const height: number = readUint32BE(bytes, 20)
  return width > 0 && height > 0 ? { width, height } : null
}

function parseWebpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 30) return null
  // "RIFF" .... "WEBP"
  if (
    bytes[0] !== 0x52 ||
    bytes[1] !== 0x49 ||
    bytes[2] !== 0x46 ||
    bytes[3] !== 0x46 ||
    bytes[8] !== 0x57 ||
    bytes[9] !== 0x45 ||
    bytes[10] !== 0x42 ||
    bytes[11] !== 0x50
  ) {
    return null
  }
  const chunkFourCc: string = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15])
  if (chunkFourCc === 'VP8X' && bytes.length >= 30) {
    const width: number = readUint24LE(bytes, 24) + 1
    const height: number = readUint24LE(bytes, 27) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunkFourCc === 'VP8 ' && bytes.length >= 30) {
    // Keyframe start code 0x9d 0x01 0x2a at bytes 23..26
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    const width: number = readUint16LE(bytes, 26) & 0x3fff
    const height: number = readUint16LE(bytes, 28) & 0x3fff
    return width > 0 && height > 0 ? { width, height } : null
  }
  if (chunkFourCc === 'VP8L' && bytes.length >= 25) {
    if (bytes[20] !== 0x2f) return null
    const b0: number = bytes[21]
    const b1: number = bytes[22]
    const b2: number = bytes[23]
    const b3: number = bytes[24]
    const width: number = (b0 | ((b1 & 0x3f) << 8)) + 1
    const height: number = ((b1 >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10)) + 1
    return width > 0 && height > 0 ? { width, height } : null
  }
  return null
}

function parseJpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let offset: number = 2
  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return null
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.length) return null
    const marker: number = bytes[offset]
    offset += 1

    // Standalone markers without length
    if (
      marker === 0xd8 ||
      marker === 0xd9 ||
      (marker >= 0xd0 && marker <= 0xd7) ||
      marker === 0x01
    ) {
      continue
    }
    // Start of Scan: image data begins, no more SOF headers in this stream
    if (marker === 0xda) return null
    if (offset + 1 >= bytes.length) return null

    const segmentLength: number = readUint16BE(bytes, offset)
    if (segmentLength < 2) return null

    const isSofMarker: boolean =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSofMarker) {
      if (offset + 7 > bytes.length) return null
      const height: number = readUint16BE(bytes, offset + 3)
      const width: number = readUint16BE(bytes, offset + 5)
      return width > 0 && height > 0 ? { width, height } : null
    }

    offset += segmentLength
  }
  return null
}
