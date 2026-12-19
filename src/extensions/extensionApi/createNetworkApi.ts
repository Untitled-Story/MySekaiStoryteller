import { listen, type Event as TauriEvent, type UnlistenFn } from '@tauri-apps/api/event'
import {
  EXTENSION_HTTP_STREAM_EVENT,
  abortExtensionHttpRequest,
  extensionHttpFetch,
  extensionHttpFetchStream,
  type ExtensionHttpStreamPayload
} from '../api'
import type { ExtensionApi } from '../types'

type NetworkApiDependencies = {
  listen: typeof listen
  abortExtensionHttpRequest: typeof abortExtensionHttpRequest
  extensionHttpFetch: typeof extensionHttpFetch
  extensionHttpFetchStream: typeof extensionHttpFetchStream
}

const defaultDependencies: NetworkApiDependencies = {
  listen,
  abortExtensionHttpRequest,
  extensionHttpFetch,
  extensionHttpFetchStream
}

export function createNetworkApi(
  dependencies: NetworkApiDependencies = defaultDependencies
): ExtensionApi['net'] {
  return {
    fetch: async (url, init) => {
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const requestId: string = crypto.randomUUID()
      const requestBody = init?.body
      const bodyBase64 =
        requestBody instanceof ArrayBuffer
          ? encodeBase64(new Uint8Array(requestBody))
          : requestBody instanceof Uint8Array
            ? encodeBase64(requestBody)
            : undefined
      const rawPromise = dependencies.extensionHttpFetch({
        url,
        method: init?.method,
        headers: init?.headers,
        body: typeof requestBody === 'string' ? requestBody : undefined,
        bodyBase64,
        responseType: init?.responseType,
        timeoutMs: init?.timeoutMs,
        requestId
      })
      const raw = init?.signal
        ? await new Promise<Awaited<typeof rawPromise>>((resolve, reject): void => {
            const onAbort = (): void => {
              void dependencies.abortExtensionHttpRequest(requestId).catch((): void => undefined)
              reject(new DOMException('Aborted', 'AbortError'))
            }
            init.signal?.addEventListener('abort', onAbort, { once: true })
            rawPromise.then(
              (value): void => {
                init.signal?.removeEventListener('abort', onAbort)
                resolve(value)
              },
              (err: unknown): void => {
                init.signal?.removeEventListener('abort', onAbort)
                reject(err)
              }
            )
          })
        : await rawPromise
      return {
        status: raw.status,
        ok: raw.ok,
        headers: raw.headers,
        text: async (): Promise<string> => raw.body,
        json: async <T = unknown>(): Promise<T> => JSON.parse(raw.body) as T,
        bytes: async (): Promise<Uint8Array> =>
          raw.bodyBase64 ? decodeBase64(raw.bodyBase64) : new TextEncoder().encode(raw.body),
        arrayBuffer: async (): Promise<ArrayBuffer> => {
          const bytes = raw.bodyBase64
            ? decodeBase64(raw.bodyBase64)
            : new TextEncoder().encode(raw.body)
          return bytes.buffer.slice(
            bytes.byteOffset,
            bytes.byteOffset + bytes.byteLength
          ) as ArrayBuffer
        }
      }
    },
    fetchStream: async (url, init, handlers): Promise<void> => {
      if (init?.responseType === 'bytes' && !handlers.onBytes) {
        throw new Error('responseType "bytes" requires an onBytes handler')
      }
      if (init?.responseType !== 'bytes' && !handlers.onChunk) {
        throw new Error('Text streaming requires an onChunk handler')
      }
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      const streamId: string = crypto.randomUUID()
      let unlisten: UnlistenFn | null = null
      let settled = false

      await new Promise<void>((resolve, reject): void => {
        const finish = (result?: { readonly error: unknown }): void => {
          if (settled) return
          settled = true
          unlisten?.()
          unlisten = null
          init?.signal?.removeEventListener('abort', onAbort)
          if (result) reject(result.error)
          else resolve()
        }

        const onAbort = (): void => {
          void dependencies.abortExtensionHttpRequest(streamId).catch((): void => undefined)
          finish({ error: new DOMException('Aborted', 'AbortError') })
        }
        const fail = (error: unknown): void => {
          void dependencies.abortExtensionHttpRequest(streamId).catch((): void => undefined)
          finish({ error })
        }
        init?.signal?.addEventListener('abort', onAbort, { once: true })

        void dependencies
          .listen<ExtensionHttpStreamPayload>(
            EXTENSION_HTTP_STREAM_EVENT,
            (event: TauriEvent<ExtensionHttpStreamPayload>): void => {
              const payload = event.payload
              if (payload.streamId !== streamId || settled) return
              try {
                if (payload.kind === 'headers') {
                  handlers.onHeaders?.({
                    status: payload.status ?? 200,
                    ok: Boolean(payload.ok),
                    headers: payload.headers ?? {}
                  })
                } else if (payload.kind === 'chunk') {
                  if (init?.responseType === 'bytes') {
                    if (typeof payload.chunkBase64 !== 'string') {
                      fail(new Error('Invalid binary stream chunk'))
                      return
                    }
                    handlers.onBytes?.(decodeBase64(payload.chunkBase64))
                  } else if (typeof payload.chunk === 'string') {
                    handlers.onChunk?.(payload.chunk)
                  } else {
                    fail(new Error('Invalid text stream chunk'))
                    return
                  }
                } else if (payload.kind === 'done') {
                  finish()
                } else if (payload.kind === 'error') {
                  finish({ error: new Error(payload.error || 'Stream error') })
                }
              } catch (error: unknown) {
                fail(error)
              }
            }
          )
          .then((dispose: UnlistenFn): void => {
            if (settled) {
              dispose()
              return
            }
            unlisten = dispose
            void dependencies
              .extensionHttpFetchStream(streamId, {
                url,
                method: init?.method,
                headers: init?.headers,
                body: typeof init?.body === 'string' ? init.body : undefined,
                bodyBase64:
                  init?.body instanceof ArrayBuffer
                    ? encodeBase64(new Uint8Array(init.body))
                    : init?.body instanceof Uint8Array
                      ? encodeBase64(init.body)
                      : undefined,
                responseType: init?.responseType,
                timeoutMs: init?.timeoutMs
              })
              .catch((err: unknown): void => {
                finish({ error: err })
              })
          })
          .catch((err: unknown): void => {
            finish({ error: err })
          })
      })
    }
  }
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}
