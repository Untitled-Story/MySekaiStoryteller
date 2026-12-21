import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createProjectTextureLoader,
  type ProjectTextureLike,
  type ProjectTextureLoader
} from '../projectImageLoader'
import type { FetchedProjectAssetBlob } from '../projectAssetMedia'

type FakeTexture = ProjectTextureLike & {
  id: string
  destroyed: boolean
  source: { destroyed: boolean }
  destroyCount: number
}

function makeFakeTexture(id: string): FakeTexture {
  const texture: FakeTexture = {
    id,
    destroyed: false,
    source: { destroyed: false },
    destroyCount: 0,
    destroy(destroySource?: boolean): void {
      texture.destroyed = true
      if (destroySource) {
        texture.source.destroyed = true
      }
      texture.destroyCount += 1
    }
  }
  return texture
}

function makeFakeBlob(): FetchedProjectAssetBlob {
  return {
    blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    size: 3,
    contentType: 'image/png'
  }
}

test('createProjectTextureLoader deduplicates concurrent fallback loads for the same mss URL', async (): Promise<void> => {
  let fetchCount: number = 0
  let releaseFetch!: () => void
  const gate: Promise<void> = new Promise<void>((resolve: () => void): void => {
    releaseFetch = resolve
  })

  const loader: ProjectTextureLoader<FakeTexture> = createProjectTextureLoader<FakeTexture>({
    loadPrimary: async (): Promise<FakeTexture> => {
      throw new TypeError('Failed to fetch')
    },
    fetchBlob: async (): Promise<FetchedProjectAssetBlob> => {
      fetchCount += 1
      await gate
      return makeFakeBlob()
    },
    decodeBlob: async (_blob: Blob, label: string): Promise<FakeTexture> => makeFakeTexture(label)
  })

  const url: string = 'http://mss.localhost/D%3A/35.png'
  const first: Promise<FakeTexture> = loader.load(url)
  const second: Promise<FakeTexture> = loader.load(url)
  releaseFetch()

  const [texA, texB]: [FakeTexture, FakeTexture] = await Promise.all([first, second])
  assert.equal(fetchCount, 1)
  assert.equal(texA, texB)
  assert.equal(loader.cacheSize(), 1)
})

test('createProjectTextureLoader passes through errors on non-mss URLs without fallback', async (): Promise<void> => {
  let fetchCalled: boolean = false
  const loader: ProjectTextureLoader<FakeTexture> = createProjectTextureLoader<FakeTexture>({
    loadPrimary: async (): Promise<FakeTexture> => {
      throw new Error('primary failed')
    },
    fetchBlob: async (): Promise<FetchedProjectAssetBlob> => {
      fetchCalled = true
      return makeFakeBlob()
    },
    decodeBlob: async (_blob: Blob, label: string): Promise<FakeTexture> => makeFakeTexture(label)
  })

  await assert.rejects(
    (): Promise<FakeTexture> => loader.load('http://tauri.localhost/assets/ui.svg'),
    /primary failed/
  )
  assert.equal(fetchCalled, false)
})

test('createProjectTextureLoader reloads when cached texture source is destroyed', async (): Promise<void> => {
  let decodeCount: number = 0
  const loader: ProjectTextureLoader<FakeTexture> = createProjectTextureLoader<FakeTexture>({
    loadPrimary: async (): Promise<FakeTexture> => {
      throw new TypeError('Failed to fetch')
    },
    fetchBlob: async (): Promise<FetchedProjectAssetBlob> => makeFakeBlob(),
    decodeBlob: async (): Promise<FakeTexture> => {
      decodeCount += 1
      return makeFakeTexture(`tex-${decodeCount}`)
    }
  })

  const url: string = 'http://mss.localhost/D%3A/bg.png'
  const first: FakeTexture = await loader.load(url)
  assert.equal(first.id, 'tex-1')

  // Simulate TextureSource destroyed independently of Texture wrapper.
  first.source.destroyed = true

  const second: FakeTexture = await loader.load(url)
  assert.equal(second.id, 'tex-2')
  assert.equal(decodeCount, 2)
})

test('createProjectTextureLoader evicts and destroys least-recently-used texture above maxCacheEntries', async (): Promise<void> => {
  const created: FakeTexture[] = []
  const loader: ProjectTextureLoader<FakeTexture> = createProjectTextureLoader<FakeTexture>({
    maxCacheEntries: 2,
    loadPrimary: async (): Promise<FakeTexture> => {
      throw new TypeError('Failed to fetch')
    },
    fetchBlob: async (): Promise<FetchedProjectAssetBlob> => makeFakeBlob(),
    decodeBlob: async (_blob: Blob, label: string): Promise<FakeTexture> => {
      const tex: FakeTexture = makeFakeTexture(label)
      created.push(tex)
      return tex
    }
  })

  const a: FakeTexture = await loader.load('http://mss.localhost/D%3A/a.png')
  const b: FakeTexture = await loader.load('http://mss.localhost/D%3A/b.png')
  // Touch `a` so `b` becomes least-recently-used.
  assert.equal(await loader.load('http://mss.localhost/D%3A/a.png'), a)
  const c: FakeTexture = await loader.load('http://mss.localhost/D%3A/c.png')

  // Allow microtask eviction destroy to settle.
  await Promise.resolve()

  assert.equal(loader.cacheSize(), 2)
  assert.equal(a.destroyed, false)
  assert.equal(b.destroyed, true)
  assert.equal(b.source.destroyed, true)
  assert.equal(c.destroyed, false)
})

test('createProjectTextureLoader cleans up failed fallback entry so subsequent retry succeeds', async (): Promise<void> => {
  let attempt: number = 0
  const loader: ProjectTextureLoader<FakeTexture> = createProjectTextureLoader<FakeTexture>({
    loadPrimary: async (): Promise<FakeTexture> => {
      throw new TypeError('Failed to fetch')
    },
    fetchBlob: async (): Promise<FetchedProjectAssetBlob> => {
      attempt += 1
      if (attempt === 1) {
        throw new Error('range timeout')
      }
      return makeFakeBlob()
    },
    decodeBlob: async (_blob: Blob, label: string): Promise<FakeTexture> => makeFakeTexture(label)
  })

  const url: string = 'http://mss.localhost/D%3A/retry.png'
  await assert.rejects((): Promise<FakeTexture> => loader.load(url), /range timeout/)
  assert.equal(loader.cacheSize(), 0)

  const recovered: FakeTexture = await loader.load(url)
  assert.equal(recovered.id, url)
  assert.equal(loader.cacheSize(), 1)
})
