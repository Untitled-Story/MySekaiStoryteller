import { z } from 'zod'
import { NATSUME_PLACEMENT_PRESET_NAMES } from '@/story/schema'

export const ModelAssetSchema = z.object({
  name: z.string().optional(),
  modelId: z.string().min(1),
  normalScale: z.number().default(2.1),
  smallScale: z.number().default(1.8),
  anchor: z.number().default(0.5)
})

export const BackgroundAssetSchema = z.object({
  name: z.string().optional(),
  path: z.string()
})

export const VoiceAssetSchema = z.object({
  name: z.string().optional(),
  path: z.string()
})

// How this project places an effect package by default; stories adjust it per snippet.
export const EffectPlacementSchema = z.object({
  preset: z.enum(NATSUME_PLACEMENT_PRESET_NAMES),
  scale: z.number().positive(),
  offset: z.object({ x: z.number(), y: z.number() })
})

export const EffectAssetSchema = z.object({
  name: z.string().optional(),
  path: z.string(),
  placement: EffectPlacementSchema.optional()
})

export const ProjectAssetsSchema = z.object({
  models: z.record(z.string(), ModelAssetSchema).default({}),
  backgrounds: z.record(z.string(), BackgroundAssetSchema).default({}),
  voices: z.record(z.string(), VoiceAssetSchema).default({}),
  effects: z.record(z.string(), EffectAssetSchema).default({})
})

export const ProjectAssetKindSchema = z.enum(['models', 'backgrounds', 'voices', 'effects'])

export const ProjectAssetMutationResultSchema = z.object({
  key: z.string().min(1),
  assets: ProjectAssetsSchema
})

export const ProjectAssetReferenceSchema = z.object({
  snippetId: z.string().uuid().nullable(),
  snippetType: z.string().min(1),
  path: z.string().min(1)
})

export type ModelAsset = z.infer<typeof ModelAssetSchema>
export type BackgroundAsset = z.infer<typeof BackgroundAssetSchema>
export type VoiceAsset = z.infer<typeof VoiceAssetSchema>
export type EffectPlacement = z.infer<typeof EffectPlacementSchema>
export type EffectAsset = z.infer<typeof EffectAssetSchema>
export type ProjectAssets = z.infer<typeof ProjectAssetsSchema>
export type ProjectAssetKind = z.infer<typeof ProjectAssetKindSchema>
export type ProjectAssetMutationResult = z.infer<typeof ProjectAssetMutationResultSchema>
export type ProjectAssetReference = z.infer<typeof ProjectAssetReferenceSchema>
