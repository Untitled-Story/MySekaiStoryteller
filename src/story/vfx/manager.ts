import type { Container, Filter, Ticker } from 'pixi.js'
import type { EffectTargetData } from '@/story/schema'
import { StoryAbortError, type StoryPixiAccessApi } from '@/story/types'
import type {
  StoryVisualEffect,
  StoryVisualEffectContext,
  StoryVisualEffectFactoryRegistration,
  StoryVisualEffectRegistry,
  StoryVisualEffectTarget
} from './types'

export type StoryVisualEffectManagerOptions = {
  pixi: StoryPixiAccessApi
  registry: StoryVisualEffectRegistry
  resolveTarget(target: EffectTargetData): StoryVisualEffectTarget
  animateLinear(
    animation: (progress: number) => void,
    timeMs: number,
    signal?: AbortSignal
  ): Promise<void>
  offlineMode?: boolean
  random?: () => number
}

export type StoryApplyVisualEffectOptions = {
  effectId: string
  effectName: string
  target: EffectTargetData
  config?: unknown
  durationMs?: number
  // When false, `apply` resolves once the effect is attached and the transition plays on its own.
  blocking?: boolean
  signal?: AbortSignal
}

type ManagedVisualEffect = {
  effectId: string
  target: StoryVisualEffectTarget
  effects: StoryVisualEffect[]
  progress: number
  transitionAbort: AbortController | null
}

export class StoryVisualEffectManager {
  private readonly effects = new Map<string, ManagedVisualEffect>()
  private readonly ticker: Ticker
  private readonly update = (ticker: Ticker): void => this.updateAll(ticker.deltaTime)
  private readonly pixi: StoryPixiAccessApi
  private readonly registry: StoryVisualEffectRegistry
  private readonly resolveTarget: (target: EffectTargetData) => StoryVisualEffectTarget
  private readonly animateLinear: StoryVisualEffectManagerOptions['animateLinear']
  private readonly offlineMode: boolean
  private readonly random: () => number
  private destroyed = false

  constructor({
    pixi,
    registry,
    resolveTarget,
    animateLinear,
    offlineMode = false,
    random = Math.random
  }: StoryVisualEffectManagerOptions) {
    this.pixi = pixi
    this.ticker = pixi.app.ticker
    this.registry = registry
    this.resolveTarget = resolveTarget
    this.animateLinear = animateLinear
    this.offlineMode = offlineMode
    this.random = random
    if (!this.offlineMode) {
      this.ticker.add(this.update)
    }
  }

  async apply({
    effectId,
    effectName,
    target: targetData,
    config,
    durationMs = 0,
    blocking = true,
    signal
  }: StoryApplyVisualEffectOptions): Promise<void> {
    if (this.destroyed) return
    if (signal?.aborted) throw new StoryAbortError()
    await this.remove(effectId, 0)
    if (this.destroyed) return
    if (signal?.aborted) throw new StoryAbortError()

    const target: StoryVisualEffectTarget = this.resolveTarget(targetData)
    const registrations: StoryVisualEffectFactoryRegistration[] = this.registry.resolve(effectName)
    const supportedTargets: readonly StoryVisualEffectTarget['type'][] =
      this.registry.getSupportedTargets(effectName)
    if (!supportedTargets.includes(target.type)) {
      throw new Error(
        `VFX ${effectName} 不支持 ${target.type} target，仅支持: ${supportedTargets.join(', ')}`
      )
    }

    const context: StoryVisualEffectContext = {
      app: this.pixi.app,
      pixi: this.pixi,
      target,
      animateLinear: this.animateLinear,
      random: this.random
    }
    const effects: StoryVisualEffect[] = registrations.map(
      (registration: StoryVisualEffectFactoryRegistration): StoryVisualEffect =>
        registration.factory(context, config)
    )
    const managed: ManagedVisualEffect = {
      effectId,
      target,
      effects,
      progress: 0,
      transitionAbort: null
    }
    this.effects.set(effectId, managed)

    for (const effect of effects) {
      attachEffect(target.container, effect)
      effect.enabled = true
      effect.setProgress?.(0)
    }

    // The first frame should already show the effect, not an empty container.
    try {
      await waitWithSignal(
        Promise.all(
          effects.map((effect: StoryVisualEffect): Promise<void> | undefined => effect.ready)
        ),
        signal
      )
    } catch (error: unknown) {
      if (this.effects.get(effectId) === managed) {
        this.effects.delete(effectId)
        destroyManagedEffect(managed)
      }
      throw error
    }
    if (this.destroyed || this.effects.get(effectId) !== managed) return
    if (signal?.aborted) {
      this.effects.delete(effectId)
      destroyManagedEffect(managed)
      throw new StoryAbortError()
    }

    const transition: Promise<void> = this.animateProgress(managed, 1, durationMs, signal)
    if (blocking) {
      await transition
      return
    }
    // A cancelled playback aborts the transition; there is nobody left to report that to.
    transition.catch((): void => undefined)
  }

  async remove(effectId: string, durationMs = 0): Promise<void> {
    const managed: ManagedVisualEffect | undefined = this.effects.get(effectId)
    if (!managed) return

    await this.animateProgress(managed, 0, durationMs)
    if (this.effects.get(effectId) === managed) {
      this.effects.delete(effectId)
      destroyManagedEffect(managed)
    }
  }

  async removeMatching(predicate: (effectId: string) => boolean, durationMs = 0): Promise<void> {
    const matchingIds: string[] = [...this.effects.keys()].filter(predicate)
    await Promise.all(
      matchingIds.map((effectId: string): Promise<void> => this.remove(effectId, durationMs))
    )
  }

  async clear(durationMs = 0): Promise<void> {
    await this.removeMatching((): boolean => true, durationMs)
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    if (!this.offlineMode) {
      this.ticker.remove(this.update)
    }
    this.effects.forEach((effect: ManagedVisualEffect): void => {
      destroyManagedEffect(effect)
    })
    this.effects.clear()
  }

  stepMs(deltaMs: number): void {
    if (this.destroyed) return
    this.updateAll(deltaMs * 0.06)
  }

  waitUntilReady(): Promise<void> | void {
    if (this.effects.size === 0) return
    let pending: Promise<void>[] | null = null
    this.effects.forEach((managed: ManagedVisualEffect): void => {
      managed.effects.forEach((effect: StoryVisualEffect): void => {
        if (effect.ready) {
          if (!pending) pending = []
          pending.push(effect.ready)
        }
      })
    })
    if (pending) {
      return Promise.all(pending).then((): void => undefined)
    }
  }

  private async animateProgress(
    managed: ManagedVisualEffect,
    targetProgress: number,
    durationMs: number,
    signal?: AbortSignal
  ): Promise<void> {
    managed.transitionAbort?.abort()
    managed.transitionAbort = null

    const startProgress: number = managed.progress
    const applyProgress = (progress: number): void => {
      if (this.destroyed || this.effects.get(managed.effectId) !== managed) return
      managed.progress = startProgress + (targetProgress - startProgress) * progress
      for (const effect of managed.effects) {
        effect.setProgress?.(managed.progress)
      }
    }

    if (signal?.aborted) throw new StoryAbortError()
    if (durationMs <= 0) {
      applyProgress(1)
      return
    }

    const controller: AbortController = new AbortController()
    managed.transitionAbort = controller
    const forwardAbort = (): void => {
      controller.abort()
    }
    signal?.addEventListener('abort', forwardAbort, { once: true })
    try {
      await this.animateLinear(applyProgress, durationMs, controller.signal)
    } finally {
      signal?.removeEventListener('abort', forwardAbort)
      if (managed.transitionAbort === controller) {
        managed.transitionAbort = null
      }
    }
  }

  private updateAll(delta: number): void {
    for (const managed of this.effects.values()) {
      for (const effect of managed.effects) {
        if (effect.enabled) effect.update(delta)
      }
    }
  }
}

function attachEffect(target: Container, effect: StoryVisualEffect): void {
  if (effect.container && effect.container.parent !== target) {
    effect.container.removeFromParent()
    target.addChild(effect.container)
  }
  if (effect.parentFilters && effect.parentFilters.length > 0) {
    target.filters = [...toFilterArray(target.filters), ...effect.parentFilters]
  }
}

function destroyManagedEffect(managed: ManagedVisualEffect): void {
  managed.transitionAbort?.abort()
  managed.transitionAbort = null
  for (const effect of managed.effects) {
    effect.enabled = false
    effect.container?.removeFromParent()
    effect.clearAllParticles?.()
    if (effect.parentFilters && effect.parentFilters.length > 0) {
      managed.target.container.filters = toFilterArray(managed.target.container.filters).filter(
        (filter: Filter): boolean => !effect.parentFilters?.includes(filter)
      )
    }
    effect.destroyEffect()
  }
}

function waitWithSignal(promise: Promise<unknown>, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    return promise.then((): void => undefined)
  }
  if (signal.aborted) {
    promise.catch((): void => undefined)
    return Promise.reject(new StoryAbortError())
  }
  return new Promise<void>((resolve, reject): void => {
    const onAbort = (): void => {
      promise.catch((): void => undefined)
      reject(new StoryAbortError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (): void => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      (error: unknown): void => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      }
    )
  })
}

function toFilterArray(filters: readonly Filter[] | Filter | null | undefined): Filter[] {
  if (Array.isArray(filters)) return [...filters]
  return filters ? [filters as Filter] : []
}
