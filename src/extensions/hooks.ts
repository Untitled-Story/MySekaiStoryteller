import { useContext, useSyncExternalStore } from 'react'
import type { ExtensionHost, ExtensionHostSnapshot } from './host'
import { ExtensionHostContext } from './extensionHostContext'
import type { ExtensionSlotId, RegisteredCommand, RegisteredPage, RegisteredSlot } from './types'

export function useExtensionHost(): ExtensionHost {
  return useContext(ExtensionHostContext)
}

export function useExtensionSnapshot(): ExtensionHostSnapshot {
  const host: ExtensionHost = useExtensionHost()
  return useSyncExternalStore(
    (onStoreChange: () => void): (() => void) => host.subscribe(onStoreChange),
    (): ExtensionHostSnapshot => host.getSnapshot(),
    (): ExtensionHostSnapshot => host.getSnapshot()
  )
}

export function useExtensionPages(): readonly RegisteredPage[] {
  return useExtensionSnapshot().pages
}

export function useExtensionCommands(): readonly RegisteredCommand[] {
  return useExtensionSnapshot().commands
}

export function useExtensionSlots(slotId: ExtensionSlotId): readonly RegisteredSlot[] {
  const snapshot: ExtensionHostSnapshot = useExtensionSnapshot()
  return snapshot.slots.filter((entry: RegisteredSlot): boolean => entry.slot === slotId)
}
