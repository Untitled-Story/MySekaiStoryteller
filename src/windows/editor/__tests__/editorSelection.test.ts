import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applySelection,
  clearMultiSelection,
  EMPTY_SELECTION,
  pruneSelection,
  selectMany,
  selectOnly,
  type SelectionState
} from '../editorSelection'

const VISIBLE: readonly string[] = ['a', 'b', 'c', 'd', 'e']

function ids(state: SelectionState): string[] {
  return [...state.ids]
}

test('replace selects only the clicked snippet and leaves multi-select', () => {
  const state: SelectionState = applySelection(
    { ids: ['a', 'b'], primary: 'b', anchor: 'a', multi: true },
    'replace',
    'd',
    VISIBLE
  )
  assert.deepEqual(state, { ids: ['d'], primary: 'd', anchor: 'd', multi: false })
})

test('toggle adds a snippet and makes it the primary one and the new anchor', () => {
  const state: SelectionState = applySelection(selectOnly('a'), 'toggle', 'c', VISIBLE)
  assert.deepEqual(ids(state), ['a', 'c'])
  assert.equal(state.primary, 'c')
  assert.equal(state.anchor, 'c')
})

test('toggle removes a selected snippet and moves the primary one to the last that remains', () => {
  const start: SelectionState = { ids: ['a', 'b', 'c'], primary: 'c', anchor: 'c', multi: false }
  const state: SelectionState = applySelection(start, 'toggle', 'c', VISIBLE)
  assert.deepEqual(ids(state), ['a', 'b'])
  assert.equal(state.primary, 'b')
  assert.equal(state.anchor, 'b')
})

test('toggling a snippet that is not primary keeps the primary one', () => {
  const start: SelectionState = { ids: ['a', 'b', 'c'], primary: 'c', anchor: 'a', multi: false }
  const state: SelectionState = applySelection(start, 'toggle', 'b', VISIBLE)
  assert.deepEqual(ids(state), ['a', 'c'])
  assert.equal(state.primary, 'c')
  assert.equal(state.anchor, 'a')
})

test('toggling the only selected snippet off clears the selection', () => {
  const state: SelectionState = applySelection(selectOnly('a'), 'toggle', 'a', VISIBLE)
  assert.equal(state, EMPTY_SELECTION)
})

test('range selects from the anchor to the target in either direction and replaces the rest', () => {
  const start: SelectionState = { ids: ['b', 'e'], primary: 'e', anchor: 'b', multi: false }
  const forward: SelectionState = applySelection(start, 'range', 'd', VISIBLE)
  assert.deepEqual(ids(forward), ['b', 'c', 'd'])
  assert.equal(forward.primary, 'd')
  assert.equal(forward.anchor, 'b')

  const backward: SelectionState = applySelection(
    { ids: ['d'], primary: 'd', anchor: 'd', multi: false },
    'range',
    'b',
    VISIBLE
  )
  assert.deepEqual(ids(backward), ['b', 'c', 'd'])
  assert.equal(backward.anchor, 'd')
})

test('extending a range keeps what was selected before and does not repeat ids', () => {
  const start: SelectionState = { ids: ['a', 'c'], primary: 'c', anchor: 'c', multi: false }
  const state: SelectionState = applySelection(start, 'extend', 'e', VISIBLE)
  assert.deepEqual(ids(state), ['a', 'c', 'd', 'e'])
  assert.equal(state.primary, 'e')
})

test('range without an anchor selects just the target', () => {
  const state: SelectionState = applySelection(EMPTY_SELECTION, 'range', 'c', VISIBLE)
  assert.deepEqual(ids(state), ['c'])
})

test('a range to a snippet that is not visible changes nothing', () => {
  const start: SelectionState = selectOnly('a')
  assert.equal(applySelection(start, 'range', 'hidden', VISIBLE), start)
})

test('the first swipe starts multi-select with that snippet', () => {
  const state: SelectionState = applySelection(selectOnly('a'), 'swipe', 'c', VISIBLE)
  assert.deepEqual(state, { ids: ['c'], primary: 'c', anchor: 'c', multi: true })
})

test('swiping an unselected snippet while multi-selecting adds the range from the anchor', () => {
  const started: SelectionState = applySelection(EMPTY_SELECTION, 'swipe', 'b', VISIBLE)
  const state: SelectionState = applySelection(started, 'swipe', 'd', VISIBLE)
  assert.deepEqual(ids(state), ['b', 'c', 'd'])
  assert.equal(state.multi, true)
})

test('swiping a selected snippet removes it, and the last one leaves multi-select', () => {
  const two: SelectionState = { ids: ['b', 'c'], primary: 'c', anchor: 'b', multi: true }
  const one: SelectionState = applySelection(two, 'swipe', 'c', VISIBLE)
  assert.deepEqual(ids(one), ['b'])
  assert.equal(one.multi, true)
  assert.equal(applySelection(one, 'swipe', 'b', VISIBLE), EMPTY_SELECTION)
})

test('a tap while multi-selecting is a toggle and keeps multi-select on', () => {
  const started: SelectionState = applySelection(EMPTY_SELECTION, 'swipe', 'a', VISIBLE)
  const state: SelectionState = applySelection(started, 'toggle', 'c', VISIBLE)
  assert.deepEqual(ids(state), ['a', 'c'])
  assert.equal(state.multi, true)
})

test('clearMultiSelection keeps the primary snippet, or the one asked for', () => {
  const start: SelectionState = { ids: ['a', 'b', 'c'], primary: 'b', anchor: 'a', multi: true }
  assert.deepEqual(clearMultiSelection(start), selectOnly('b'))
  assert.deepEqual(clearMultiSelection(start, 'c'), selectOnly('c'))
})

test('clearMultiSelection leaves a plain single selection alone', () => {
  const start: SelectionState = selectOnly('a')
  assert.equal(clearMultiSelection(start), start)
})

test('selectMany focuses the first id unless another one is asked for', () => {
  assert.equal(selectMany(['a', 'b']).primary, 'a')
  assert.equal(selectMany(['a', 'b'], 'b').primary, 'b')
  assert.equal(selectMany(['a', 'b'], 'zzz').primary, 'a')
  assert.equal(selectMany([]), EMPTY_SELECTION)
})

test('pruneSelection returns the same object while every id is valid', () => {
  const start: SelectionState = { ids: ['a', 'b'], primary: 'b', anchor: 'a', multi: false }
  assert.equal(pruneSelection(start, new Set(VISIBLE), 'a'), start)
  assert.equal(pruneSelection(EMPTY_SELECTION, new Set(VISIBLE), 'a'), EMPTY_SELECTION)
})

test('pruneSelection drops missing ids and re-picks the primary one and the anchor', () => {
  const start: SelectionState = { ids: ['a', 'b', 'c'], primary: 'c', anchor: 'a', multi: true }
  const state: SelectionState = pruneSelection(start, new Set(['b', 'c', 'd']), 'd')
  assert.deepEqual(ids(state), ['b', 'c'])
  assert.equal(state.primary, 'c')
  assert.equal(state.anchor, 'c')
  assert.equal(state.multi, true)
})

test('pruneSelection falls back to the given snippet when nothing selected survives', () => {
  const start: SelectionState = { ids: ['a', 'b'], primary: 'b', anchor: 'a', multi: true }
  assert.deepEqual(pruneSelection(start, new Set(['d', 'e']), 'd'), selectOnly('d'))
  assert.equal(pruneSelection(start, new Set(['d', 'e']), null), EMPTY_SELECTION)
  assert.equal(pruneSelection(start, new Set(['d', 'e']), 'missing'), EMPTY_SELECTION)
})

test('a range from an anchor that is no longer visible selects just the target', () => {
  const start: SelectionState = {
    ids: ['hidden'],
    primary: 'hidden',
    anchor: 'hidden',
    multi: false
  }
  const state: SelectionState = applySelection(start, 'range', 'c', VISIBLE)
  assert.deepEqual(ids(state), ['c'])
  assert.equal(state.anchor, 'c')
})

test('a swipe over a lone selection starts a fresh multi-selection with only that snippet', () => {
  const state: SelectionState = applySelection(selectOnly('a'), 'swipe', 'c', VISIBLE)
  assert.deepEqual(ids(state), ['c'])
  assert.equal(state.multi, true)
})
