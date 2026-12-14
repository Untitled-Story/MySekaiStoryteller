import assert from 'node:assert/strict'
import test from 'node:test'
import { selectModeForClick } from '../../windows/editor/editorSelection'
import {
  clickModifierBindingsConflict,
  clickModifierLabels,
  clickModifiersFromEvent,
  DEFAULT_SHORTCUTS,
  hasClickModifier,
  matchesClickModifiers,
  normalizeShortcutSettings,
  TOGGLE_SELECT_MODIFIER
} from '../shortcuts'
import type { ClickModifierBinding, ShortcutSettings } from '../types'

type Held = { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }

function held(keys: Held): {
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
} {
  return {
    ctrlKey: keys.ctrlKey ?? false,
    metaKey: keys.metaKey ?? false,
    altKey: keys.altKey ?? false,
    shiftKey: keys.shiftKey ?? false
  }
}

function binding(keys: Partial<ClickModifierBinding>): ClickModifierBinding {
  return { primary: false, control: false, meta: false, alt: false, shift: false, ...keys }
}

const SHIFT: ClickModifierBinding = binding({ shift: true })

test('Shift is the default range key and Ctrl / ⌘ is the fixed toggle key', () => {
  assert.deepEqual(DEFAULT_SHORTCUTS.editor.rangeSelect, SHIFT)
  assert.equal(TOGGLE_SELECT_MODIFIER.primary, true)
})

test('a binding matches exactly the keys it names', () => {
  assert.equal(matchesClickModifiers(held({ shiftKey: true }), SHIFT), true)
  assert.equal(matchesClickModifiers(held({ shiftKey: true, altKey: true }), SHIFT), false)
  assert.equal(matchesClickModifiers(held({}), SHIFT), false)
  assert.equal(matchesClickModifiers(held({ ctrlKey: true, shiftKey: true }), SHIFT), false)
})

test('the primary key matches Ctrl or ⌘, a named key only that one', () => {
  assert.equal(matchesClickModifiers(held({ ctrlKey: true }), TOGGLE_SELECT_MODIFIER), true)
  assert.equal(matchesClickModifiers(held({ metaKey: true }), TOGGLE_SELECT_MODIFIER), true)
  assert.equal(matchesClickModifiers(held({ metaKey: true }), binding({ control: true })), false)
  assert.equal(matchesClickModifiers(held({ ctrlKey: true }), binding({ control: true })), true)
})

test('a binding without any key never matches, so a plain click is never a range', () => {
  assert.equal(matchesClickModifiers(held({}), binding({})), false)
  assert.equal(hasClickModifier(binding({})), false)
})

test('the keys held in an event become a binding', () => {
  assert.deepEqual(
    clickModifiersFromEvent(held({ ctrlKey: true, altKey: true })),
    binding({ control: true, alt: true })
  )
})

test('a range key that Ctrl / ⌘ would also trigger conflicts with the toggle key', () => {
  assert.equal(
    clickModifierBindingsConflict(binding({ control: true }), TOGGLE_SELECT_MODIFIER),
    true
  )
  assert.equal(clickModifierBindingsConflict(binding({ meta: true }), TOGGLE_SELECT_MODIFIER), true)
  assert.equal(clickModifierBindingsConflict(TOGGLE_SELECT_MODIFIER, TOGGLE_SELECT_MODIFIER), true)
  assert.equal(clickModifierBindingsConflict(SHIFT, TOGGLE_SELECT_MODIFIER), false)
  assert.equal(clickModifierBindingsConflict(binding({ alt: true }), TOGGLE_SELECT_MODIFIER), false)
  assert.equal(
    clickModifierBindingsConflict(binding({ control: true, shift: true }), TOGGLE_SELECT_MODIFIER),
    false
  )
})

test('a click selects according to the keys held and the configured range key', () => {
  assert.equal(selectModeForClick(held({}), SHIFT), 'replace')
  assert.equal(selectModeForClick(held({ shiftKey: true }), SHIFT), 'range')
  assert.equal(selectModeForClick(held({ ctrlKey: true }), SHIFT), 'toggle')
  assert.equal(selectModeForClick(held({ metaKey: true }), SHIFT), 'toggle')
  assert.equal(selectModeForClick(held({ ctrlKey: true, shiftKey: true }), SHIFT), 'extend')
  assert.equal(selectModeForClick(held({ metaKey: true, shiftKey: true }), SHIFT), 'extend')
  assert.equal(selectModeForClick(held({ altKey: true }), SHIFT), 'replace')
})

test('another range key replaces Shift and Shift then does nothing special', () => {
  const alt: ClickModifierBinding = binding({ alt: true })
  assert.equal(selectModeForClick(held({ altKey: true }), alt), 'range')
  assert.equal(selectModeForClick(held({ ctrlKey: true, altKey: true }), alt), 'extend')
  assert.equal(selectModeForClick(held({ shiftKey: true }), alt), 'replace')
  assert.equal(selectModeForClick(held({ ctrlKey: true }), alt), 'toggle')
})

test('a range key made of several keys wins over the shorter combinations', () => {
  const both: ClickModifierBinding = binding({ control: true, shift: true })
  assert.equal(selectModeForClick(held({ ctrlKey: true, shiftKey: true }), both), 'range')
  assert.equal(selectModeForClick(held({ ctrlKey: true }), both), 'toggle')
})

test('legacy settings without a range key get Shift', () => {
  const legacy = { editor: { save: DEFAULT_SHORTCUTS.editor.save } } as unknown as ShortcutSettings
  assert.deepEqual(normalizeShortcutSettings(legacy).editor.rangeSelect, SHIFT)
  assert.deepEqual(normalizeShortcutSettings(undefined).editor.rangeSelect, SHIFT)
})

test('a stored range key is kept, and an empty one falls back to Shift', () => {
  const stored = binding({ alt: true })
  const settings = {
    editor: { ...DEFAULT_SHORTCUTS.editor, rangeSelect: stored }
  } as ShortcutSettings
  assert.deepEqual(normalizeShortcutSettings(settings).editor.rangeSelect, stored)

  const empty = {
    editor: { ...DEFAULT_SHORTCUTS.editor, rangeSelect: binding({}) }
  } as ShortcutSettings
  assert.deepEqual(normalizeShortcutSettings(empty).editor.rangeSelect, SHIFT)
})

test('labels name the held keys', () => {
  assert.deepEqual(clickModifierLabels(binding({ control: true, shift: true })), ['Ctrl', 'Shift'])
  assert.deepEqual(clickModifierLabels(TOGGLE_SELECT_MODIFIER), ['Ctrl / ⌘'])
})

test('a range key with two modifiers still extends together with the toggle key', () => {
  const altShift: ClickModifierBinding = binding({ alt: true, shift: true })
  assert.equal(selectModeForClick(held({ altKey: true, shiftKey: true }), altShift), 'range')
  assert.equal(
    selectModeForClick(held({ ctrlKey: true, altKey: true, shiftKey: true }), altShift),
    'extend'
  )
  assert.equal(selectModeForClick(held({ altKey: true }), altShift), 'replace')
  assert.equal(selectModeForClick(held({ ctrlKey: true }), altShift), 'toggle')
})
