import { createContext } from 'react'
import type { ProjectMetadataEntry } from '@/project/metadata'

export type ProjectsMetadataState = {
  projects: ProjectMetadataEntry[]
  fetchProjects: () => Promise<void>
  loading: boolean
}

export const ProjectsMetadataContext = createContext<ProjectsMetadataState | null>(null)
