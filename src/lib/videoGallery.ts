type NativeGalleryBridge = {
  isSupported: () => boolean
  createVideo: (displayName: string, mimeType: string) => string
  publishVideo: (uri: string) => boolean
  discardVideo: (uri: string) => boolean
}

function getNativeGalleryBridge(): NativeGalleryBridge | undefined {
  if (typeof window === 'undefined') return undefined
  const bridge: NativeGalleryBridge | undefined = (
    window as Window & { MssGallery?: NativeGalleryBridge }
  ).MssGallery
  try {
    return bridge?.isSupported() ? bridge : undefined
  } catch {
    return undefined
  }
}

/** Whether videos can be saved straight into the device gallery (Android 10 and later). */
export function canSaveToGallery(): boolean {
  return getNativeGalleryBridge() !== undefined
}

/** Creates a pending gallery entry and returns the `content://` URI to write it to, or null on failure. */
export function createGalleryVideo(displayName: string, mimeType: string): string | null {
  try {
    const uri: string | undefined = getNativeGalleryBridge()?.createVideo(displayName, mimeType)
    return uri ? uri : null
  } catch {
    return null
  }
}

export function publishGalleryVideo(uri: string): boolean {
  try {
    return getNativeGalleryBridge()?.publishVideo(uri) ?? false
  } catch {
    return false
  }
}

export function discardGalleryVideo(uri: string): boolean {
  try {
    return getNativeGalleryBridge()?.discardVideo(uri) ?? false
  } catch {
    return false
  }
}

/** Whether a saved path is an entry created by `createGalleryVideo`. */
export function isGalleryVideoUri(path: string): boolean {
  return path.startsWith('content://media/')
}
