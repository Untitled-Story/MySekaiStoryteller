import {
  extendClickModifiers,
  matchesClickModifiers,
  TOGGLE_SELECT_MODIFIER,
  type ModifierState
} from '@/settings/shortcuts'
import type { ClickModifierBinding } from '@/settings/types'

/**
 * The snippet selection of the editor. A selection holds every selected id, the snippet the
 * inspector and preview follow (`primary`), the snippet a range selection starts from (`anchor`)
 * and whether a touch screen is in multi-select mode, where a tap toggles instead of replacing.
 * Every function returns a new state, or the same object when nothing changes.
 */
export type SelectionState = {
  /** In the order they were selected. */
  readonly ids: readonly string[]
  readonly primary: string | null
  readonly anchor: string | null
  readonly multi: boolean
}

/**
 * How a click or gesture changes the selection:
 * - `replace`: select only this snippet.
 * - `toggle`: add it, or remove it when it is selected.
 * - `range`: select everything between the anchor and it, replacing the selection.
 * - `extend`: like `range`, but keep what is already selected.
 * - `swipe`: the touch gesture. It starts multi-select on the first swipe, then removes a selected
 *   snippet or adds the range up to an unselected one.
 */
export type SelectMode = 'replace' | 'toggle' | 'range' | 'extend' | 'swipe'

/**
 * What a click does given the keys held. The range key selects a range, the range key together
 * with the toggle key (Ctrl / ⌘) extends the selection by a range, the toggle key alone adds or
 * removes the snippet, and a plain click selects only it.
 */
export function selectModeForClick(
  event: ModifierState,
  rangeSelect: ClickModifierBinding
): SelectMode {
  if (matchesClickModifiers(event, rangeSelect)) return 'range'
  if (matchesClickModifiers(event, extendClickModifiers(rangeSelect))) return 'extend'
  if (matchesClickModifiers(event, TOGGLE_SELECT_MODIFIER)) return 'toggle'
  return 'replace'
}

export const EMPTY_SELECTION: SelectionState = {
  ids: [],
  primary: null,
  anchor: null,
  multi: false
}

export function selectOnly(id: string | null): SelectionState {
  if (id === null) return EMPTY_SELECTION
  return { ids: [id], primary: id, anchor: id, multi: false }
}

/** Selects several snippets at once, for example the copies a duplication has just made. */
export function selectMany(ids: readonly string[], primary: string | null = null): SelectionState {
  if (ids.length === 0) return EMPTY_SELECTION
  const focused: string = primary !== null && ids.includes(primary) ? primary : ids[0]
  return { ids: [...ids], primary: focused, anchor: focused, multi: false }
}

export function applySelection(
  state: SelectionState,
  mode: SelectMode,
  id: string,
  visibleIds: readonly string[]
): SelectionState {
  switch (mode) {
    case 'replace':
      return selectOnly(id)
    case 'toggle':
      return toggleSelection(state, id)
    case 'range':
      return selectRange(state, id, visibleIds, false)
    case 'extend':
      return selectRange(state, id, visibleIds, true)
    case 'swipe':
      if (!state.multi) return { ids: [id], primary: id, anchor: id, multi: true }
      if (state.ids.includes(id)) return toggleSelection(state, id)
      return selectRange(state, id, visibleIds, true)
  }
}

/** Leaves multi-select and keeps one snippet: `keepId`, else the primary one, else the first. */
export function clearMultiSelection(state: SelectionState, keepId?: string): SelectionState {
  if (state.ids.length <= 1 && !state.multi) return state
  return selectOnly(keepId ?? state.primary ?? state.ids[0] ?? null)
}

/**
 * Drops selected ids that no longer exist. When nothing is left, falls back to `fallbackId`.
 * Returns the same object when every id is still valid.
 */
export function pruneSelection(
  state: SelectionState,
  validIds: ReadonlySet<string>,
  fallbackId: string | null
): SelectionState {
  const ids: string[] = state.ids.filter((id: string): boolean => validIds.has(id))
  const primaryValid: boolean = state.primary === null || validIds.has(state.primary)
  const anchorValid: boolean = state.anchor === null || validIds.has(state.anchor)
  if (ids.length === state.ids.length && primaryValid && anchorValid) return state

  if (ids.length === 0) {
    return selectOnly(fallbackId !== null && validIds.has(fallbackId) ? fallbackId : null)
  }

  const primary: string =
    state.primary !== null && validIds.has(state.primary) ? state.primary : ids[ids.length - 1]
  const anchor: string =
    state.anchor !== null && validIds.has(state.anchor) ? state.anchor : primary
  return { ids, primary, anchor, multi: state.multi }
}

function toggleSelection(state: SelectionState, id: string): SelectionState {
  if (!state.ids.includes(id)) {
    return { ids: [...state.ids, id], primary: id, anchor: id, multi: state.multi }
  }

  const ids: string[] = state.ids.filter((candidate: string): boolean => candidate !== id)
  if (ids.length === 0) return EMPTY_SELECTION
  const primary: string =
    state.primary === id || state.primary === null ? ids[ids.length - 1] : state.primary
  const anchor: string = state.anchor === id || state.anchor === null ? primary : state.anchor
  return { ids, primary, anchor, multi: state.multi }
}

function selectRange(
  state: SelectionState,
  id: string,
  visibleIds: readonly string[],
  keepExisting: boolean
): SelectionState {
  const target: number = visibleIds.indexOf(id)
  if (target < 0) return state

  const anchorId: string = state.anchor ?? state.primary ?? id
  const anchorIndex: number = visibleIds.indexOf(anchorId)
  const from: number = anchorIndex < 0 ? target : Math.min(anchorIndex, target)
  const to: number = anchorIndex < 0 ? target : Math.max(anchorIndex, target)
  const range: string[] = visibleIds.slice(from, to + 1)

  const ids: string[] = keepExisting
    ? [
        ...state.ids,
        ...range.filter((candidate: string): boolean => !state.ids.includes(candidate))
      ]
    : range
  return { ids, primary: id, anchor: anchorIndex < 0 ? id : anchorId, multi: state.multi }
}
