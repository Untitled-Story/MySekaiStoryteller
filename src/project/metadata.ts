import { z } from 'zod'

export const AssetsSummarySchema = z.object({
  models: z.number().int().nonnegative(),
  backgrounds: z.number().int().nonnegative(),
  voices: z.number().int().nonnegative()
})

export const ProjectExtensionRequirementSchema = z.object({
  id: z.string().min(1),
  range: z.string().min(1)
})

export const ProjectMetadataSchema = z.object({
  title: z.string(),
  lastModified: z.number(),
  pinned: z.boolean().optional(),
  assetsSummary: AssetsSummarySchema.optional(),
  requires: z.array(ProjectExtensionRequirementSchema).optional()
})

export const ProjectMetadataEntrySchema = ProjectMetadataSchema.extend({
  /** Stable directory identity; unlike title, this addresses the project on disk. */
  projectName: z.string().min(1)
})

export type AssetsSummary = z.infer<typeof AssetsSummarySchema>

export type ProjectExtensionRequirement = z.infer<typeof ProjectExtensionRequirementSchema>

export type ProjectMetadata = z.infer<typeof ProjectMetadataSchema>

export type ProjectMetadataEntry = z.infer<typeof ProjectMetadataEntrySchema>

export type ProjectMetadataInput = {
  title: string
  lastModified: number
  pinned?: boolean
  assetsSummary?: AssetsSummary
  requires?: ProjectExtensionRequirement[]
}
