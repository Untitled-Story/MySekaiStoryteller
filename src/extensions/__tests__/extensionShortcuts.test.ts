import assert from 'node:assert/strict'
import test from 'node:test'
import { matchingExtensionCommands } from '../extensionShortcuts'
import type { RegisteredCommand } from '../types'

type KeyEventInput = {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  defaultPrevented?: boolean
}

function keyEvent(input: KeyEventInput): KeyboardEvent {
  return {
    key: input.key,
    ctrlKey: input.ctrlKey ?? false,
    metaKey: input.metaKey ?? false,
    altKey: input.altKey ?? false,
    shiftKey: input.shiftKey ?? false,
    defaultPrevented: input.defaultPrevented ?? false
  } as KeyboardEvent
}

function command(shortcut: string): RegisteredCommand {
  return {
    id: shortcut,
    extensionId: 'test.extension',
    name: shortcut,
    title: shortcut,
    shortcut,
    run: (): void => undefined
  }
}

function matchingIds(input: KeyEventInput, ...shortcuts: string[]): readonly string[] {
  return matchingExtensionCommands(
    keyEvent(input),
    shortcuts.map((shortcut: string): RegisteredCommand => command(shortcut))
  ).map((matched: RegisteredCommand): string => matched.id)
}

test('does not match shortcuts when another keydown handler already prevented the event', () => {
  assert.deepEqual(matchingIds({ key: 'a', altKey: true, defaultPrevented: true }, 'Alt+A'), [])
})

test('requires non-Mod shortcuts to match Ctrl and Meta exactly', () => {
  assert.deepEqual(matchingIds({ key: 'a', altKey: true }, 'Alt+A'), ['Alt+A'])
  assert.deepEqual(matchingIds({ key: 'a', ctrlKey: true, altKey: true }, 'Alt+A'), [])
  assert.deepEqual(matchingIds({ key: 'a', metaKey: true, altKey: true }, 'Alt+A'), [])
  assert.deepEqual(matchingIds({ key: 'a', ctrlKey: true }, 'Ctrl+A'), ['Ctrl+A'])
  assert.deepEqual(matchingIds({ key: 'a', ctrlKey: true, metaKey: true }, 'Ctrl+A'), [])
})

test('Mod matches either Ctrl or Meta but not both together', () => {
  assert.deepEqual(matchingIds({ key: 'a', ctrlKey: true }, 'Mod+A'), ['Mod+A'])
  assert.deepEqual(matchingIds({ key: 'a', metaKey: true }, 'Mod+A'), ['Mod+A'])
  assert.deepEqual(matchingIds({ key: 'a', ctrlKey: true, metaKey: true }, 'Mod+A'), [])
})
