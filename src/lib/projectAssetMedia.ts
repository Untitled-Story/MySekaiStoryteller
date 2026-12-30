/** Matches `MAX_RANGE_RESPONSE_BYTES` in `src-tauri/src/protocol.rs`. */
export const DEFAULT_RANGE_CHUNK_BYTES: number = 8 * 1024 * 1024

/** Header prefix size fetched to read PNG / JPEG / WebP dimensions without downloading the whole file. */
const HEADER_PROBE_BYTES: number = 64 * 1024

/** Maximum extra targeted Range hops when skipping oversized JPEG metadata segments (EXIF / ICC / XMP). */
const MAX_JPEG_PROBE_HOPS: number = 4
const MAX_JPEG_PROBE_OFFSET: number = 2 * 1024 * 1024

/** Supported file extensions for static and video background assets. */
export const VIDEO_BACKGROUND_EXTENSIONS: readonly string[] = ['mp4', 'webm']
export const BACKGROUND_FILE_EXTENSIONS: readonly string[] = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  ...VIDEO_BACKGROUND_EXTENSIONS
]

/** Returns true when a project path or URL points to a supported video background file. */
export function isVideoBackgroundPath(pathOrUrl: string): boolean {
  const trimmed: string = pathOrUrl.trim()
  if (!trimmed) return false

  let pathname: string = trimmed
  try {
    pathname = new URL(trimmed).pathname
  } catch {
    // Plain relative or filesystem paths may legally contain `#` or `?` in filenames.
    pathname = trimmed
  }

  const lastSegment: string = pathname.split(/[\\/]/).pop() ?? ''
  const dotIndex: number = lastSegment.lastIndexOf('.')
  if (dotIndex < 0 || dotIndex === lastSegment.length - 1) return false

  const extension: string = lastSegment.slice(dotIndex + 1).toLowerCase()
  return VIDEO_BACKGROUND_EXTENSIONS.includes(extension)
}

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

type ContentRangeInfo = {
  start: number
  end: number
  total: number | null
}

type JpegScanResult =
  | { status: 'found'; dimensions: ImageDimensions }
  | { status: 'skip'; nextOffset: number }
  | { status: 'invalid' }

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
  let receivedWholeResponse: boolean = false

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

    if (response.status === 206) {
      const contentRange: ContentRangeInfo | null = parseContentRange(
        response.headers.get('content-range')
      )
      if (contentRange) {
        if (contentRange.start !== offset) {
          throw new Error(
            `Range GET ${url} returned unexpected start offset ${contentRange.start} (expected ${offset})`
          )
        }
        if (contentRange.total !== null && contentRange.total !== totalLength) {
          throw new Error(
            `Range GET ${url} total size changed from ${totalLength} to ${contentRange.total}`
          )
        }
      }
    }

    const buffer: ArrayBuffer = await response.arrayBuffer()
    if (buffer.byteLength === 0) {
      throw new Error(`Range GET ${url} (${offset}-${end}) returned an empty body`)
    }

    if (response.status === 200) {
      // Server ignored Range and returned the whole resource; discard earlier partial chunks so
      // we never concatenate a full body onto a partial prefix.
      chunks.length = 0
      chunks.push(buffer)
      offset = buffer.byteLength
      receivedWholeResponse = true
      break
    }

    chunks.push(buffer)
    offset += buffer.byteLength
  }

  if (!receivedWholeResponse && offset !== totalLength) {
    throw new Error(`Range GET ${url} assembled ${offset} bytes, expected ${totalLength} bytes`)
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
 * `Range` header probe (64 KiB, with bounded hops for large JPEG metadata) so large files are
 * never downloaded in full just to check warnings.
 */
export async function inspectBackgroundImageMetrics(
  url: string,
  options: InspectBackgroundImageOptions = {}
): Promise<BackgroundImageMetrics | null> {
  if (isVideoBackgroundPath(url)) {
    return null
  }
  const fetchImpl: FetchLike = options.fetchImpl ?? fetch
  const signal: AbortSignal | undefined = options.signal

  let sizeBytes: number | null = null
  try {
    const headResponse: Response = await fetchImpl(url, { method: 'HEAD', signal })
    if (!headResponse.ok) {
      return null
    }
    sizeBytes = parseContentLength(headResponse.headers.get('content-length'))
  } catch {
    return null
  }

  if (sizeBytes === 0) {
    return {
      sizeBytes: 0,
      dimensions: null,
      isLarge: false
    }
  }

  let dimensions: ImageDimensions | null = null
  try {
    dimensions = await probeImageDimensions(url, sizeBytes, fetchImpl, signal)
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
  const png: ImageDimensions | null = parsePngDimensions(bytes)
  if (png) return png
  const webp: ImageDimensions | null = parseWebpDimensions(bytes)
  if (webp) return webp
  const jpeg: JpegScanResult = scanJpegDimensions(bytes, 0)
  return jpeg.status === 'found' ? jpeg.dimensions : null
}

async function probeImageDimensions(
  url: string,
  sizeBytes: number | null,
  fetchImpl: FetchLike,
  signal: AbortSignal | undefined
): Promise<ImageDimensions | null> {
  const firstSlice: Uint8Array | null = await fetchHeaderSlice(url, 0, sizeBytes, fetchImpl, signal)
  if (!firstSlice) return null

  const png: ImageDimensions | null = parsePngDimensions(firstSlice)
  if (png) return png
  const webp: ImageDimensions | null = parseWebpDimensions(firstSlice)
  if (webp) return webp

  let scan: JpegScanResult = scanJpegDimensions(firstSlice, 0)
  let hops: number = 0
  while (
    scan.status === 'skip' &&
    hops < MAX_JPEG_PROBE_HOPS &&
    scan.nextOffset < MAX_JPEG_PROBE_OFFSET &&
    (sizeBytes === null || scan.nextOffset < sizeBytes)
  ) {
    hops += 1
    const nextOffset: number = scan.nextOffset
    const slice: Uint8Array | null = await fetchHeaderSlice(
      url,
      nextOffset,
      sizeBytes,
      fetchImpl,
      signal
    )
    if (!slice || slice.length === 0) return null
    scan = scanJpegDimensions(slice, nextOffset)
  }

  return scan.status === 'found' ? scan.dimensions : null
}

async function fetchHeaderSlice(
  url: string,
  startOffset: number,
  sizeBytes: number | null,
  fetchImpl: FetchLike,
  signal: AbortSignal | undefined
): Promise<Uint8Array | null> {
  const probeEnd: number =
    sizeBytes !== null && sizeBytes > 0
      ? Math.min(startOffset + HEADER_PROBE_BYTES - 1, sizeBytes - 1)
      : startOffset + HEADER_PROBE_BYTES - 1
  if (probeEnd < startOffset) return null

  const response: Response = await fetchImpl(url, {
    method: 'GET',
    headers: { Range: `bytes=${startOffset}-${probeEnd}` },
    signal
  })
  if (response.status !== 206 && response.status !== 200) return null
  if (startOffset > 0 && response.status === 200) {
    // Server ignored Range and returned from byte 0; do not parse it as if it began at startOffset.
    return null
  }
  const buffer: ArrayBuffer = await response.arrayBuffer()
  return new Uint8Array(buffer)
}

function parseContentLength(header: string | null): number | null {
  if (!header) return null
  const parsed: number = Number.parseInt(header.trim(), 10)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  return parsed
}

function parseContentRange(header: string | null): ContentRangeInfo | null {
  if (!header) return null
  const match: RegExpMatchArray | null = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header.trim())
  if (!match) return null
  const start: number = Number.parseInt(match[1], 10)
  const end: number = Number.parseInt(match[2], 10)
  const total: number | null = match[3] === '*' ? null : Number.parseInt(match[3], 10)
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  if (total !== null && !Number.isFinite(total)) return null
  return { start, end, total }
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
  if (bytes.length < 25) return null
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
    // Keyframe start code 0x9d 0x01 0x2a at bytes 23..25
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

function scanJpegDimensions(bytes: Uint8Array, baseOffset: number): JpegScanResult {
  let offset: number = 0
  if (baseOffset === 0) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      return { status: 'invalid' }
    }
    offset = 2
  }

  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) return { status: 'invalid' }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1
    }
    if (offset >= bytes.length) return { status: 'invalid' }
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
    if (marker === 0xda) return { status: 'invalid' }
    if (offset + 1 >= bytes.length) {
      return { status: 'skip', nextOffset: baseOffset + offset - 2 }
    }

    const segmentLength: number = readUint16BE(bytes, offset)
    if (segmentLength < 2) return { status: 'invalid' }

    const isSofMarker: boolean =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf)
    if (isSofMarker) {
      if (segmentLength < 7) return { status: 'invalid' }
      if (offset + 7 > bytes.length) {
        return { status: 'skip', nextOffset: baseOffset + offset - 2 }
      }
      const height: number = readUint16BE(bytes, offset + 3)
      const width: number = readUint16BE(bytes, offset + 5)
      return width > 0 && height > 0
        ? { status: 'found', dimensions: { width, height } }
        : { status: 'invalid' }
    }

    const nextInSlice: number = offset + segmentLength
    if (nextInSlice >= bytes.length) {
      return { status: 'skip', nextOffset: baseOffset + nextInSlice }
    }
    offset = nextInSlice
  }

  return { status: 'invalid' }
}
