import type { NATSUME_PLACEMENT_PRESET_NAMES } from '@/story/schema'
import type { ModelAnchor } from './modelAnchor'

export type PlacementPreset = {
  anchor: ModelAnchor
  scale: number
  offset: { x: number; y: number }
  // Whether particle sizes follow the model's scale like the positions do. Effects that are fitted
  // to the body need it; sparkles keep their size.
  sizeFollowsModel: boolean
}

// Starting points for effects applied to a model. `scale` and `offset` in the story adjust them.
export const NATSUME_PLACEMENT_PRESETS: Record<
  (typeof NATSUME_PLACEMENT_PRESET_NAMES)[number],
  PlacementPreset
> = {
  // Sparkles and rings around the face.
  face: { anchor: 'face', scale: 1, offset: { x: 0, y: 0 }, sizeFollowsModel: false },
  // Effects that cover the whole body and hang down from the origin, such as a hologram beam.
  body: { anchor: 'head', scale: 3.6, offset: { x: 0, y: 0 }, sizeFollowsModel: true },
  // Effects on the ground.
  feet: { anchor: 'feet', scale: 1, offset: { x: 0, y: 0 }, sizeFollowsModel: false }
}
