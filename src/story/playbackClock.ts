import type { Application, Ticker } from 'pixi.js'
import { pauseSekaiLive2DSounds, resumeSekaiLive2DSounds } from '@/lib/live2d'
import { StoryAbortError } from './types'

type ClockTask = {
  tick(deltaMs: number): void
  cancel(): void
}

export type StoryPlaybackClockOptions = {
  offlineMode?: boolean
}

export class StoryPlaybackClock {
  private readonly app: Application
  private readonly offlineMode: boolean
  private readonly tasks: Set<ClockTask> = new Set()
  private readonly taskScratch: ClockTask[] = []
  private readonly resumeWaiters: Set<() => void> = new Set()
  private readonly pauseListeners: Set<(paused: boolean) => void> = new Set()
  private readonly tick = (ticker: Ticker): void => {
    this.advance(ticker.elapsedMS)
  }
  private paused: boolean = false
  private destroyed: boolean = false
  private totalElapsedMs: number = 0
  private settledDuringAdvance: boolean = false

  constructor(app: Application, options: StoryPlaybackClockOptions = {}) {
    this.app = app
    this.offlineMode = options.offlineMode ?? false
    if (!this.offlineMode) {
      this.app.ticker.add(this.tick)
    }
  }

  get isPaused(): boolean {
    return this.paused
  }

  get elapsedTimeMs(): number {
    return this.totalElapsedMs
  }

  get activeTaskCount(): number {
    return this.tasks.size
  }

  onPauseChange(listener: (paused: boolean) => void): () => void {
    this.pauseListeners.add(listener)
    return (): void => {
      this.pauseListeners.delete(listener)
    }
  }

  pause(): void {
    if (this.destroyed || this.paused) return

    this.paused = true
    this.emitPauseChange(true)
    if (this.offlineMode) return

    pauseSekaiLive2DSounds(this)
    this.app.render()
    this.app.ticker.stop()
  }

  resume(): void {
    if (this.destroyed || !this.paused) return

    this.paused = false
    this.emitPauseChange(false)
    if (!this.offlineMode) {
      this.app.ticker.start()
      resumeSekaiLive2DSounds(this)
    }
    for (const resolve of this.resumeWaiters) {
      resolve()
    }
    this.resumeWaiters.clear()
  }

  delay(timeMs: number, signal?: AbortSignal): Promise<void> {
    if (timeMs <= 0) {
      this.throwIfUnavailable(signal)
      return Promise.resolve()
    }

    let elapsedMs = 0
    return this.createTask((deltaMs: number, complete: () => void): void => {
      elapsedMs += deltaMs
      if (elapsedMs >= timeMs) complete()
    }, signal)
  }

  animate(
    animation: (progress: number) => void,
    timeMs: number,
    signal?: AbortSignal
  ): Promise<void> {
    this.throwIfUnavailable(signal)
    animation(0)

    if (timeMs < 30) {
      animation(1)
      return Promise.resolve()
    }

    let elapsedMs = 0
    return this.createTask((deltaMs: number, complete: () => void): void => {
      elapsedMs = Math.min(timeMs, elapsedMs + deltaMs)
      const progress = elapsedMs / timeMs
      animation(progress)
      if (progress >= 1) {
        animation(1)
        complete()
      }
    }, signal)
  }

  waitUntil(predicate: () => boolean, signal?: AbortSignal): Promise<void> {
    this.throwIfUnavailable(signal)
    if (predicate()) return Promise.resolve()

    return this.createTask((_deltaMs: number, complete: () => void): void => {
      if (predicate()) complete()
    }, signal)
  }

  waitForResume(signal?: AbortSignal): Promise<void> {
    this.throwIfUnavailable(signal)
    if (!this.paused) return Promise.resolve()

    return new Promise<void>((resolve, reject) => {
      const abort = (): void => {
        this.resumeWaiters.delete(onResume)
        reject(new StoryAbortError())
      }
      const onResume = (): void => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      this.resumeWaiters.add(onResume)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  interrupt(): void {
    if (this.destroyed) return
    const wasPaused: boolean = this.paused
    this.paused = false
    if (wasPaused) {
      this.emitPauseChange(false)
    }
    if (!this.offlineMode) {
      this.app.ticker.start()
      resumeSekaiLive2DSounds(this)
    }

    for (const task of [...this.tasks]) {
      task.cancel()
    }
    this.tasks.clear()

    for (const resolve of this.resumeWaiters) {
      resolve()
    }
    this.resumeWaiters.clear()
  }

  cancel(): void {
    if (this.destroyed) return

    this.interrupt()
    this.destroyed = true
    this.pauseListeners.clear()
    if (!this.offlineMode) {
      this.app.ticker.remove(this.tick)
    }
  }

  step(deltaMs: number): boolean {
    return this.advance(deltaMs)
  }

  private advance(rawDeltaMs: number): boolean {
    if (this.destroyed || this.paused) return false

    // A resumed browser ticker can report the entire paused interval. Cap it to prevent jumps.
    const deltaMs = this.offlineMode
      ? Math.max(rawDeltaMs, 0)
      : Math.min(Math.max(rawDeltaMs, 0), 20)
    this.totalElapsedMs += deltaMs
    this.settledDuringAdvance = false
    const count: number = this.tasks.size
    if (count > 0) {
      const scratch: ClockTask[] = this.taskScratch
      scratch.length = 0
      for (const task of this.tasks) {
        scratch.push(task)
      }
      for (let i: number = 0; i < count; i += 1) {
        scratch[i].tick(deltaMs)
      }
      scratch.length = 0
    }
    return this.settledDuringAdvance
  }

  private createTask(
    runner: (deltaMs: number, complete: () => void) => void,
    signal?: AbortSignal
  ): Promise<void> {
    this.throwIfUnavailable(signal)

    return new Promise<void>((resolve, reject) => {
      let settled = false
      let task: ClockTask | null = null

      const settle = (error?: unknown): void => {
        if (settled) return
        settled = true
        this.settledDuringAdvance = true
        if (task) this.tasks.delete(task)
        signal?.removeEventListener('abort', abort)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }
      const abort = (): void => settle(new StoryAbortError())
      const complete = (): void => settle()

      task = {
        tick: (deltaMs: number): void => {
          try {
            runner(deltaMs, complete)
          } catch (error: unknown) {
            settle(error)
          }
        },
        cancel: abort
      }
      this.tasks.add(task)
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  private emitPauseChange(paused: boolean): void {
    for (const listener of [...this.pauseListeners]) {
      listener(paused)
    }
  }

  private throwIfUnavailable(signal?: AbortSignal): void {
    if (this.destroyed || signal?.aborted) {
      throw new StoryAbortError()
    }
  }
}
