import type { JSX } from 'react'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { describeError, logger } from '@/lib/logger'
import { cn } from '@/lib/style'
import { useExtensionHost, useExtensionSlots } from './hooks'
import type { DisposeFn, ExtensionSlotContext, ExtensionSlotId, RegisteredSlot } from './types'

export function ExtensionSlot({
  name,
  className,
  projectName = null,
  selectedSnippetId = null,
  selectedSnippet = null
}: {
  name: ExtensionSlotId
  className?: string
  projectName?: string | null
  selectedSnippetId?: string | null
  selectedSnippet?: ExtensionSlotContext['selectedSnippet']
}): JSX.Element {
  const host = useExtensionHost()
  const entries: readonly RegisteredSlot[] = useExtensionSlots(name)
  const windowTarget = host.getSnapshot().window

  const context: ExtensionSlotContext = useMemo(
    (): ExtensionSlotContext => ({
      slot: name,
      window: windowTarget,
      projectName,
      selectedSnippetId,
      selectedSnippet
    }),
    [name, windowTarget, projectName, selectedSnippetId, selectedSnippet]
  )

  return (
    <div
      data-ext-slot={name}
      className={cn(entries.length === 0 ? 'contents' : 'flex items-center gap-1.5', className)}
    >
      {entries.map(
        (entry: RegisteredSlot): JSX.Element => (
          <ExtensionSlotItem key={entry.id} entry={entry} context={context} />
        )
      )}
    </div>
  )
}

function ExtensionSlotItem({
  entry,
  context
}: {
  entry: RegisteredSlot
  context: ExtensionSlotContext
}): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const latestContextRef = useRef<ExtensionSlotContext>(context)
  const mountedRef = useRef<boolean>(false)

  useEffect((): void => {
    latestContextRef.current = context
  }, [context])

  // Mount once per registered slot entry; avoid destroying/rebuilding DOM on selection changes.
  useLayoutEffect((): (() => void) => {
    const container: HTMLDivElement | null = containerRef.current
    if (!container) return (): void => undefined

    let cleanup: DisposeFn | void
    try {
      cleanup = entry.mount(container, latestContextRef.current)
      mountedRef.current = true
    } catch (error: unknown) {
      logger.error('extensions.slot_mount_failed', {
        extensionId: entry.extensionId,
        slotId: entry.id,
        slot: entry.slot,
        error: describeError(error)
      })
    }

    return (): void => {
      mountedRef.current = false
      try {
        if (typeof cleanup === 'function') cleanup()
      } catch (error: unknown) {
        logger.warn('extensions.slot_unmount_failed', {
          extensionId: entry.extensionId,
          slotId: entry.id,
          error: describeError(error)
        })
      }
      container.replaceChildren()
    }
  }, [entry])

  useEffect((): void => {
    const container: HTMLDivElement | null = containerRef.current
    if (!mountedRef.current || !container || !entry.update) return
    try {
      entry.update(container, context)
    } catch (error: unknown) {
      logger.warn('extensions.slot_update_failed', {
        extensionId: entry.extensionId,
        slotId: entry.id,
        error: describeError(error)
      })
    }
  }, [entry, context])

  return (
    <div
      ref={containerRef}
      data-ext-id={entry.extensionId}
      data-ext-item={entry.id}
      className="animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none"
    />
  )
}
