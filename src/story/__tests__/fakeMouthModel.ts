export type FakeMouthModel = {
  lipSync: boolean
  coreModel: { addParameterValueById: (id: unknown, value: number) => void }
  getIdSafe: (id: string) => unknown
  on: (event: 'beforeModelUpdate', listener: () => void) => unknown
  motionManager: {
    currentAnalyzer?: { fftSize: number; getFloatTimeDomainData: (a: Float32Array) => void }
  }
  /** One update of the model: emits `beforeModelUpdate`, then what was added is in `added`. */
  frame: () => void
  added: Map<string, number>
  listenerCount: () => number
}

/** Stands in for the engine's internal model, which is all the mouth layer talks to. */
export function createFakeMouthModel(): FakeMouthModel {
  const listeners: Array<() => void> = []
  const added: Map<string, number> = new Map<string, number>()
  return {
    lipSync: true,
    coreModel: {
      addParameterValueById: (id: unknown, value: number): void => {
        added.set(String(id), (added.get(String(id)) ?? 0) + value)
      }
    },
    getIdSafe: (id: string): unknown => `id:${id}`,
    on: (_event: 'beforeModelUpdate', listener: () => void): number => listeners.push(listener),
    motionManager: {},
    frame: (): void => {
      added.clear()
      listeners.forEach((listener: () => void): void => listener())
    },
    added,
    listenerCount: (): number => listeners.length
  }
}
