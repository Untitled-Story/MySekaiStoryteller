import type { ClickModifierBinding, ShortcutBinding, ShortcutSettings } from './types'

export const DEFAULT_SHORTCUTS: ShortcutSettings = {
  editor: {
    save: createShortcutBinding('s', true),
    undo: createShortcutBinding('z', true),
    redo: createShortcutBinding('z', true, true),
    rangeSelect: createClickModifierBinding({ shift: true })
  },
  player: {
    reload: createShortcutBinding('r', true),
    enterFullscreen: createShortcutBinding('F11'),
    exitFullscreen: createShortcutBinding('Escape'),
    close: createShortcutBinding('w', true)
  }
}

export function defaultShortcutSettings(): ShortcutSettings {
  return {
    editor: {
      save: { ...DEFAULT_SHORTCUTS.editor.save },
      undo: { ...DEFAULT_SHORTCUTS.editor.undo },
      redo: { ...DEFAULT_SHORTCUTS.editor.redo },
      rangeSelect: { ...DEFAULT_SHORTCUTS.editor.rangeSelect }
    },
    player: {
      reload: { ...DEFAULT_SHORTCUTS.player.reload },
      enterFullscreen: { ...DEFAULT_SHORTCUTS.player.enterFullscreen },
      exitFullscreen: { ...DEFAULT_SHORTCUTS.player.exitFullscreen },
      close: { ...DEFAULT_SHORTCUTS.player.close }
    }
  }
}

export function normalizeShortcutSettings(value?: ShortcutSettings): ShortcutSettings {
  return {
    editor: {
      save: normalizeShortcutBinding(value?.editor?.save, DEFAULT_SHORTCUTS.editor.save),
      undo: normalizeShortcutBinding(value?.editor?.undo, DEFAULT_SHORTCUTS.editor.undo),
      redo: normalizeShortcutBinding(value?.editor?.redo, DEFAULT_SHORTCUTS.editor.redo),
      rangeSelect: normalizeClickModifierBinding(
        value?.editor?.rangeSelect,
        DEFAULT_SHORTCUTS.editor.rangeSelect
      )
    },
    player: {
      reload: normalizeShortcutBinding(value?.player?.reload, DEFAULT_SHORTCUTS.player.reload),
      enterFullscreen: normalizeShortcutBinding(
        value?.player?.enterFullscreen,
        DEFAULT_SHORTCUTS.player.enterFullscreen
      ),
      exitFullscreen: normalizeShortcutBinding(
        value?.player?.exitFullscreen,
        DEFAULT_SHORTCUTS.player.exitFullscreen
      ),
      close: normalizeShortcutBinding(value?.player?.close, DEFAULT_SHORTCUTS.player.close)
    }
  }
}

export function shortcutBindingFromEvent(event: KeyboardEvent): ShortcutBinding | null {
  if (isModifierKey(event.key)) return null

  return {
    key: normalizeShortcutKey(event.key),
    primary: false,
    control: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey
  }
}

export function matchesShortcut(event: KeyboardEvent, binding: ShortcutBinding): boolean {
  return (
    normalizeShortcutKey(event.key) === normalizeShortcutKey(binding.key) &&
    shortcutModifiersMatch(binding, event.ctrlKey, event.metaKey) &&
    event.altKey === binding.alt &&
    event.shiftKey === binding.shift
  )
}

export function shortcutBindingsConflict(left: ShortcutBinding, right: ShortcutBinding): boolean {
  if (
    normalizeShortcutKey(left.key) !== normalizeShortcutKey(right.key) ||
    left.alt !== right.alt ||
    left.shift !== right.shift
  ) {
    return false
  }

  return [
    [false, false],
    [true, false],
    [false, true],
    [true, true]
  ].some(
    ([control, meta]: readonly boolean[]): boolean =>
      shortcutModifiersMatch(left, control, meta) && shortcutModifiersMatch(right, control, meta)
  )
}

export function shortcutBindingsEqual(left: ShortcutBinding, right: ShortcutBinding): boolean {
  return (
    normalizeShortcutKey(left.key) === normalizeShortcutKey(right.key) &&
    left.primary === right.primary &&
    left.control === right.control &&
    left.meta === right.meta &&
    left.alt === right.alt &&
    left.shift === right.shift
  )
}

/**
 * Adding to or removing from a selection with the click. It is not configurable: it is the same
 * modifier every file manager uses, Ctrl on Windows and Linux and ⌘ on macOS.
 */
export type ModifierState = Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>

export const TOGGLE_SELECT_MODIFIER: ClickModifierBinding = {
  primary: true,
  control: false,
  meta: false,
  alt: false,
  shift: false
}

/** The modifier keys held in a mouse or keyboard event. */
export function clickModifiersFromEvent(event: ModifierState): ClickModifierBinding {
  return {
    primary: false,
    control: event.ctrlKey,
    meta: event.metaKey,
    alt: event.altKey,
    shift: event.shiftKey
  }
}

export function hasClickModifier(binding: ClickModifierBinding): boolean {
  return binding.primary || binding.control || binding.meta || binding.alt || binding.shift
}

/** Whether exactly the keys of the binding are held. */
export function matchesClickModifiers(
  event: ModifierState,
  binding: ClickModifierBinding
): boolean {
  return (
    hasClickModifier(binding) &&
    shortcutModifiersMatch(binding, event.ctrlKey, event.metaKey) &&
    event.altKey === binding.alt &&
    event.shiftKey === binding.shift
  )
}

/** Whether some combination of held keys would match both bindings. */
export function clickModifierBindingsConflict(
  left: ClickModifierBinding,
  right: ClickModifierBinding
): boolean {
  if (left.alt !== right.alt || left.shift !== right.shift) return false

  return [
    [false, false],
    [true, false],
    [false, true],
    [true, true]
  ].some(
    ([control, meta]: readonly boolean[]): boolean =>
      hasClickModifier(left) &&
      hasClickModifier(right) &&
      shortcutModifiersMatch(left, control, meta) &&
      shortcutModifiersMatch(right, control, meta)
  )
}

export function clickModifierBindingsEqual(
  left: ClickModifierBinding,
  right: ClickModifierBinding
): boolean {
  return (
    left.primary === right.primary &&
    left.control === right.control &&
    left.meta === right.meta &&
    left.alt === right.alt &&
    left.shift === right.shift
  )
}

/** The keys of the binding, without the click itself. */
export function clickModifierLabels(binding: ClickModifierBinding): readonly string[] {
  const labels: string[] = []
  if (binding.primary) labels.push('Ctrl / ⌘')
  if (binding.control) labels.push('Ctrl')
  if (binding.meta) labels.push('⌘')
  if (binding.alt) labels.push('Alt')
  if (binding.shift) labels.push('Shift')
  return labels
}

/** The keys that must be held for a click to select a range and keep the earlier selection. */
export function extendClickModifiers(range: ClickModifierBinding): ClickModifierBinding {
  return {
    primary: true,
    control: range.control,
    meta: range.meta,
    alt: range.alt,
    shift: range.shift
  }
}

export function shortcutBindingLabels(binding: ShortcutBinding): readonly string[] {
  const labels: string[] = []
  if (binding.primary) labels.push('Ctrl / ⌘')
  if (binding.control) labels.push('Ctrl')
  if (binding.meta) labels.push('⌘')
  if (binding.alt) labels.push('Alt')
  if (binding.shift) labels.push('Shift')
  labels.push(formatShortcutKey(binding.key))
  return labels
}

function createShortcutBinding(
  key: string,
  primary: boolean = false,
  shift: boolean = false
): ShortcutBinding {
  return { key, primary, control: false, meta: false, alt: false, shift }
}

function createClickModifierBinding(keys: Partial<ClickModifierBinding>): ClickModifierBinding {
  return { primary: false, control: false, meta: false, alt: false, shift: false, ...keys }
}

function normalizeClickModifierBinding(
  value: ClickModifierBinding | undefined,
  fallback: ClickModifierBinding
): ClickModifierBinding {
  if (!value || typeof value !== 'object') return { ...fallback }
  const binding: ClickModifierBinding = {
    primary: value.primary === true,
    control: value.control === true,
    meta: value.meta === true,
    alt: value.alt === true,
    shift: value.shift === true
  }
  // Nothing held would turn every plain click into a range selection.
  return hasClickModifier(binding) ? binding : { ...fallback }
}

function normalizeShortcutBinding(
  value: ShortcutBinding | undefined,
  fallback: ShortcutBinding
): ShortcutBinding {
  if (!value || typeof value.key !== 'string' || value.key.length === 0) {
    return { ...fallback }
  }

  return {
    key: normalizeShortcutKey(value.key),
    primary: value.primary === true,
    control: value.control === true,
    meta: value.meta === true,
    alt: value.alt === true,
    shift: value.shift === true
  }
}

function normalizeShortcutKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key
}

function formatShortcutKey(key: string): string {
  if (key === ' ') return 'Space'
  if (key.length === 1) return key.toUpperCase()
  return key
}

function isModifierKey(key: string): boolean {
  return ['Alt', 'AltGraph', 'Control', 'Meta', 'Shift'].includes(key)
}

function shortcutModifiersMatch(
  binding: Pick<ShortcutBinding, 'primary' | 'control' | 'meta'>,
  control: boolean,
  meta: boolean
): boolean {
  if (!binding.primary) return control === binding.control && meta === binding.meta
  if (!control && !meta) return false
  if (binding.control && !control) return false
  if (binding.meta && !meta) return false
  return true
}
