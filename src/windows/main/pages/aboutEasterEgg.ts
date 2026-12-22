export const EASTER_EGG_PHRASE: string = 'Logo is designed by WhiteMist'

export const KONAMI_BABA_SEQUENCE: readonly string[] = [
  'ArrowUp',
  'ArrowUp',
  'ArrowDown',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ArrowLeft',
  'ArrowRight',
  'KeyB',
  'KeyA',
  'KeyB',
  'KeyA'
]

export type TapZone = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'center'

const ALL_TAP_ZONES_COUNT: number = 5
const CORNER_THRESHOLD: number = 0.28
const CENTER_MIN: number = 0.32
const CENTER_MAX: number = 0.68
export const DEFAULT_CORNER_TAP_TIMEOUT_MS: number = 6000

export type KonamiStepResult = {
  nextBuffer: readonly string[]
  triggered: boolean
}

export type CornerTapState = {
  visited: readonly TapZone[]
  lastTapMs: number | null
}

export type CornerTapStepResult = {
  nextState: CornerTapState
  triggered: boolean
}

export function createInitialCornerTapState(): CornerTapState {
  return { visited: [], lastTapMs: null }
}

/** Advances the sliding key-code buffer and reports whether the full ↑↑↓↓←→←→BABA sequence matched. */
export function advanceKonamiBuffer(buffer: readonly string[], code: string): KonamiStepResult {
  const combined: string[] = [...buffer, code]
  const trimmed: string[] =
    combined.length > KONAMI_BABA_SEQUENCE.length
      ? combined.slice(combined.length - KONAMI_BABA_SEQUENCE.length)
      : combined

  const matched: boolean =
    trimmed.length === KONAMI_BABA_SEQUENCE.length &&
    trimmed.every((value: string, index: number): boolean => value === KONAMI_BABA_SEQUENCE[index])

  if (matched) {
    return { nextBuffer: [], triggered: true }
  }
  return { nextBuffer: trimmed, triggered: false }
}

/** Maps a viewport tap coordinate to one of the four corners or the center zone. */
export function classifyViewportTapZone(
  clientX: number,
  clientY: number,
  viewportWidth: number,
  viewportHeight: number
): TapZone | null {
  if (viewportWidth <= 0 || viewportHeight <= 0) return null
  const nx: number = clientX / viewportWidth
  const ny: number = clientY / viewportHeight
  if (nx < 0 || nx > 1 || ny < 0 || ny > 1) return null

  const left: boolean = nx <= CORNER_THRESHOLD
  const right: boolean = nx >= 1 - CORNER_THRESHOLD
  const top: boolean = ny <= CORNER_THRESHOLD
  const bottom: boolean = ny >= 1 - CORNER_THRESHOLD

  if (top && left) return 'top-left'
  if (top && right) return 'top-right'
  if (bottom && left) return 'bottom-left'
  if (bottom && right) return 'bottom-right'

  if (nx >= CENTER_MIN && nx <= CENTER_MAX && ny >= CENTER_MIN && ny <= CENTER_MAX) {
    return 'center'
  }
  return null
}

/**
 * Tracks distinct taps across all four corners and the center within a rolling timeout window.
 * Triggers once all 5 zones have been tapped.
 */
export function advanceCornerTapState(
  state: CornerTapState,
  zone: TapZone | null,
  nowMs: number,
  timeoutMs: number = DEFAULT_CORNER_TAP_TIMEOUT_MS
): CornerTapStepResult {
  const expired: boolean = state.lastTapMs !== null && nowMs - state.lastTapMs > timeoutMs
  if (!zone) {
    return {
      nextState: expired ? createInitialCornerTapState() : state,
      triggered: false
    }
  }

  const baseVisited: readonly TapZone[] = expired ? [] : state.visited
  const nextVisited: TapZone[] = baseVisited.includes(zone)
    ? [...baseVisited]
    : [...baseVisited, zone]

  if (nextVisited.length >= ALL_TAP_ZONES_COUNT) {
    return {
      nextState: createInitialCornerTapState(),
      triggered: true
    }
  }

  return {
    nextState: { visited: nextVisited, lastTapMs: nowMs },
    triggered: false
  }
}
