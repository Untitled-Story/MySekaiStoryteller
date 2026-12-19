import assert from 'node:assert/strict'
import test from 'node:test'
import type { ExtensionHttpStreamPayload } from '../../api'
import { trackAsyncDisposer } from '../createExtensionApi'
import { createNetworkApi } from '../createNetworkApi'

test('an async progress listener is disposed when its extension stops during registration', async () => {
  let resolveRegistration: ((dispose: () => void) => void) | undefined
  let listenerDisposeCount: number = 0
  const registration: Promise<() => void> = new Promise((resolve): void => {
    resolveRegistration = resolve
  })
  const extensionDisposers: Array<() => void> = []
  const track = (dispose: () => void): (() => void) => {
    let disposed: boolean = false
    const wrapped = (): void => {
      if (disposed) return
      disposed = true
      dispose()
    }
    extensionDisposers.push(wrapped)
    return wrapped
  }

  const pendingListener: Promise<() => void> = trackAsyncDisposer(registration, track)
  extensionDisposers.forEach((dispose): void => dispose())
  resolveRegistration?.((): void => {
    listenerDisposeCount += 1
  })

  const returnedDispose: () => void = await pendingListener
  returnedDispose()
  assert.equal(listenerDisposeCount, 1)
})

test('a stream rejects when a callback throws a falsey value', async () => {
  let onStreamEvent: ((event: { readonly payload: ExtensionHttpStreamPayload }) => void) | undefined
  let abortCount: number = 0
  const dependencies = {
    listen: async (
      _eventName: string,
      handler: (event: { readonly payload: ExtensionHttpStreamPayload }) => void
    ): Promise<() => void> => {
      onStreamEvent = handler
      return (): void => undefined
    },
    abortExtensionHttpRequest: async (): Promise<void> => {
      abortCount += 1
    },
    extensionHttpFetch: async () => ({ status: 200, ok: true, headers: {}, body: '' }),
    extensionHttpFetchStream: async (streamId: string): Promise<void> => {
      onStreamEvent?.({ payload: { streamId, kind: 'chunk', chunk: 'data' } })
    }
  } as unknown as Parameters<typeof createNetworkApi>[0]

  const network = createNetworkApi(dependencies)
  let rejected: boolean = false
  try {
    await network.fetchStream(
      'https://example.test/events',
      {},
      {
        onChunk: (): void => {
          throw undefined
        }
      }
    )
  } catch (error: unknown) {
    rejected = true
    assert.equal(error, undefined)
  }

  assert.equal(rejected, true)
  assert.equal(abortCount, 1)
})
