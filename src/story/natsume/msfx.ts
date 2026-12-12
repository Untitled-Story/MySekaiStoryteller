import { unzipSync } from 'fflate'
import { z } from 'zod'

const MSFX_MANIFEST_FILE: string = 'manifest.json'
const MAX_MSFX_MANIFEST_BYTES: number = 256 * 1024
const MAX_MSFX_NOAP_BYTES: number = 64 * 1024 * 1024

// Reference pixels (at the 1080 px stage height) per Unity world unit for particle sizes. Project
// SEKAI draws 100; this is larger because our models are shown larger. Chosen by eye.
export const DEFAULT_PIXELS_PER_UNIT: number = 150
// Emitter positions use another unit than particle sizes. This gives 1.055 reference pixels per
// position unit (1080 / 1024, from the game's model scale) once multiplied by `pixelsPerUnit`.
export const DEFAULT_ROOT_SCALE: number = 1.055 / DEFAULT_PIXELS_PER_UNIT

export const MsfxManifestSchema = z.object({
  format: z.literal('msfx/1'),
  noap: z.object({
    file: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-fA-F]{64}$/),
    entryId: z.number().int().nonnegative().optional()
  }),
  host: z
    .object({
      pixelsPerUnit: z.number().positive().default(DEFAULT_PIXELS_PER_UNIT),
      // Scale of the host canvas above the entry root; see Natsume's `rootScale` instance option.
      rootScale: z.number().positive().default(DEFAULT_ROOT_SCALE),
      // Default placement of the effect. A story's own `scale` and `offset` apply on top of these.
      scale: z.number().positive().default(1),
      // Reference pixels (1080 px stage height) from the anchor point: the stage centre, or the
      // model's anchor when applied to a model. Y grows downwards.
      offset: z
        .object({ x: z.number().default(0), y: z.number().default(0) })
        .default({ x: 0, y: 0 }),
      // Draw every outermost rendered emitter group at the origin of the entry root.
      overlay: z.boolean().default(true),
      // Unity sorting layer ID -> draw rank, for layers the package does not describe itself.
      sortingLayers: z.record(z.string().regex(/^-?\d+$/), z.number()).default({}),
      // Node paths below the entry root whose render offset is aligned to their parent. `*` matches
      // exactly one node name.
      align: z.array(z.string().min(1)).default([])
    })
    .default({
      pixelsPerUnit: DEFAULT_PIXELS_PER_UNIT,
      rootScale: DEFAULT_ROOT_SCALE,
      overlay: true,
      scale: 1,
      offset: { x: 0, y: 0 },
      sortingLayers: {},
      align: []
    })
})

export type MsfxManifest = z.output<typeof MsfxManifestSchema>

export type MsfxPackage = {
  manifest: MsfxManifest
  noap: Uint8Array
}

export function readMsfx(bytes: Uint8Array): MsfxPackage {
  const manifestArchive: Record<string, Uint8Array> = unzipSync(bytes, {
    filter: (file): boolean => {
      if (file.name !== MSFX_MANIFEST_FILE) return false
      if (file.originalSize > MAX_MSFX_MANIFEST_BYTES) {
        throw new Error('特效包 manifest.json 超过大小上限')
      }
      return true
    }
  })
  const manifestBytes: Uint8Array | undefined = manifestArchive[MSFX_MANIFEST_FILE]
  if (!manifestBytes) throw new Error('特效包缺少 manifest.json')
  if (manifestBytes.byteLength > MAX_MSFX_MANIFEST_BYTES) {
    throw new Error('特效包 manifest.json 超过大小上限')
  }

  const manifest: MsfxManifest = MsfxManifestSchema.parse(
    JSON.parse(new TextDecoder().decode(manifestBytes))
  )
  const noapArchive: Record<string, Uint8Array> = unzipSync(bytes, {
    filter: (file): boolean => {
      if (file.name !== manifest.noap.file) return false
      if (file.originalSize > MAX_MSFX_NOAP_BYTES) {
        throw new Error(`特效包 ${manifest.noap.file} 超过大小上限`)
      }
      return true
    }
  })
  const noap: Uint8Array | undefined = noapArchive[manifest.noap.file]
  if (!noap) throw new Error(`特效包缺少 ${manifest.noap.file}`)
  if (noap.byteLength > MAX_MSFX_NOAP_BYTES) {
    throw new Error(`特效包 ${manifest.noap.file} 超过大小上限`)
  }

  return { manifest, noap }
}
