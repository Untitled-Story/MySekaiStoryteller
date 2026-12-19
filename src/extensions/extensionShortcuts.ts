import type { RegisteredCommand } from './types'

export function matchingExtensionCommands(
  event: KeyboardEvent,
  commands: readonly RegisteredCommand[]
): readonly RegisteredCommand[] {
  if (event.defaultPrevented) return []
  return commands.filter((command: RegisteredCommand): boolean =>
    command.shortcut ? matchesExtensionShortcut(event, command.shortcut) : false
  )
}

function matchesExtensionShortcut(event: KeyboardEvent, shortcut: string): boolean {
  const parts: string[] = shortcut
    .split('+')
    .map((part: string): string => part.trim().toLowerCase())
  const key: string | undefined = parts.pop()
  if (!key) return false
  const expectsPrimary: boolean = parts.includes('mod') || parts.includes('cmdorctrl')
  const expectsCtrl: boolean = parts.includes('ctrl') || parts.includes('control')
  const expectsMeta: boolean =
    parts.includes('meta') || parts.includes('cmd') || parts.includes('command')
  const expectsAlt: boolean = parts.includes('alt') || parts.includes('option')
  const expectsShift: boolean = parts.includes('shift')
  if (!expectsPrimary && !expectsCtrl && !expectsMeta && !expectsAlt) return false

  const modifiersMatch: boolean = expectsPrimary
    ? (event.ctrlKey || event.metaKey) &&
      !(event.ctrlKey && event.metaKey) &&
      !expectsCtrl &&
      !expectsMeta
    : event.ctrlKey === expectsCtrl && event.metaKey === expectsMeta

  return (
    modifiersMatch &&
    event.altKey === expectsAlt &&
    event.shiftKey === expectsShift &&
    event.key.toLowerCase() === key
  )
}
