import { StoryVisualEffectRegistry } from '@/story/vfx/types'
import type { StoryVisualEffectFactory } from '@/story/vfx/types'
import { createNatsumeEffectFactory } from '@/story/natsume/NatsumeVisualEffect'
import type { StoryEffectLibrary } from '@/story/natsume/library'
import { createHologramEffect } from './HologramEffect'
import { createTriangleParticleEffect } from './TriangleParticleEffect'
import {
  createBlurEffect,
  createColorOverlayEffect,
  createCrtEffect,
  createGrayscaleEffect,
  createOldFilmEffect
} from './FilterEffects'

const ALL_TARGETS = ['Model', 'Stage', 'Screen'] as const

// Without a library the registration still reports its targets, which is all the editor needs.
export function createBuiltinVisualEffectRegistry(
  effectLibrary?: StoryEffectLibrary
): StoryVisualEffectRegistry {
  const natsumeFactory: StoryVisualEffectFactory = effectLibrary
    ? createNatsumeEffectFactory(effectLibrary)
    : (): never => {
        throw new Error('特效资源尚未加载')
      }

  return new StoryVisualEffectRegistry([
    {
      name: 'Natsume',
      targets: ALL_TARGETS,
      factory: natsumeFactory
    },
    {
      name: 'builtin:hologram-beam',
      targets: ['Model'],
      factory: createHologramEffect
    },
    {
      name: 'TriangleParticles',
      targets: ['Model'],
      factory: createTriangleParticleEffect
    },
    {
      name: 'Hologram',
      targets: ['Model'],
      effects: ['builtin:hologram-beam', 'TriangleParticles']
    },
    {
      name: 'Grayscale',
      targets: ALL_TARGETS,
      factory: createGrayscaleEffect
    },
    {
      name: 'Blur',
      targets: ALL_TARGETS,
      factory: createBlurEffect
    },
    {
      name: 'OldFilm',
      targets: ALL_TARGETS,
      factory: createOldFilmEffect
    },
    {
      name: 'CRT',
      targets: ALL_TARGETS,
      factory: createCrtEffect
    },
    {
      name: 'ColorOverlay',
      targets: ALL_TARGETS,
      factory: createColorOverlayEffect
    }
  ])
}
