import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Command, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter
} from '@/components/ui/Dialog'
import { Button } from '@/components/ui/Button'
import { Toast } from '@/components/ui/Toast'
import { Input } from '@/components/ui/Input'
import { describeError, logger } from '@/lib/logger'
import { cn } from '@/lib/style'
import type { ActiveExtensionDialog, ExtensionUiBridge } from './host'
import { useExtensionHost, useExtensionSnapshot } from './hooks'
import type { DisposeFn, RegisteredCommand } from './types'

type ConfirmOptions = {
  title: string
  description?: string
  confirmLabel?: string
  cancelLabel?: string
}
type Notice = { id: number; message: string; variant: 'info' | 'success' | 'error' }

export function ExtensionUiHost(): JSX.Element {
  const snapshot = useExtensionSnapshot()
  const host = useExtensionHost()
  const { t } = useTranslation()
  const [confirm, setConfirm] = useState<ConfirmOptions | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const confirmResolver = useRef<((result: boolean) => void) | null>(null)
  const noticeId = useRef<number>(0)

  useEffect((): (() => void) => {
    const bridge: ExtensionUiBridge = {
      notify: (message, variant): void => setNotice({ id: ++noticeId.current, message, variant }),
      confirm: (options): Promise<boolean> => {
        confirmResolver.current?.(false)
        setConfirm(options)
        return new Promise<boolean>((resolve): void => {
          confirmResolver.current = resolve
        })
      }
    }
    return host.setUiBridge(bridge)
  }, [host])

  const resolveConfirm = (result: boolean): void => {
    confirmResolver.current?.(result)
    confirmResolver.current = null
    setConfirm(null)
  }

  return (
    <>
      <ExtensionDialogRenderer dialog={snapshot.activeDialog} />
      <ExtensionCommandPalette commands={snapshot.commands} />
      <Dialog
        open={confirm !== null}
        onOpenChange={(open): void => {
          if (!open) resolveConfirm(false)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirm?.title}</DialogTitle>
            <DialogDescription>{confirm?.description ?? confirm?.title}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={(): void => resolveConfirm(false)}>
              {confirm?.cancelLabel ?? t('common.cancel')}
            </Button>
            <Button onClick={(): void => resolveConfirm(true)}>
              {confirm?.confirmLabel ?? t('common.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {notice ? (
        <Toast
          key={notice.id}
          message={notice.message}
          variant={notice.variant}
          closeLabel={t('common.close')}
          onDismiss={(): void => setNotice(null)}
        />
      ) : null}
    </>
  )
}

function ExtensionDialogRenderer({
  dialog
}: {
  dialog: ActiveExtensionDialog | null
}): JSX.Element {
  const host = useExtensionHost()
  const sizeClass: string =
    dialog?.options.size === 'lg'
      ? 'sm:max-w-4xl'
      : dialog?.options.size === 'sm'
        ? 'sm:max-w-md'
        : 'sm:max-w-2xl'

  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open: boolean): void => {
        if (!open) host.closeActiveDialog()
      }}
    >
      <DialogContent
        className={cn('flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0', sizeClass)}
      >
        {dialog ? (
          <>
            <DialogHeader className="shrink-0 border-b px-6 py-4">
              <DialogTitle>{dialog.options.title}</DialogTitle>
              {dialog.options.description ? (
                <DialogDescription>{dialog.options.description}</DialogDescription>
              ) : (
                <DialogDescription className="sr-only">{dialog.options.title}</DialogDescription>
              )}
            </DialogHeader>
            <ExtensionDialogBody key={dialog.id} dialog={dialog} />
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function ExtensionDialogBody({ dialog }: { dialog: ActiveExtensionDialog }): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)

  useLayoutEffect((): (() => void) => {
    const container: HTMLDivElement | null = containerRef.current
    if (!container) return (): void => undefined

    let cleanup: DisposeFn | void
    try {
      cleanup = dialog.options.mount(container, { close: dialog.close })
    } catch (error: unknown) {
      logger.error('extensions.dialog_mount_failed', {
        extensionId: dialog.extensionId,
        error: describeError(error)
      })
    }

    return (): void => {
      try {
        if (typeof cleanup === 'function') cleanup()
      } catch (error: unknown) {
        logger.warn('extensions.dialog_unmount_failed', {
          extensionId: dialog.extensionId,
          error: describeError(error)
        })
      }
      container.replaceChildren()
    }
  }, [dialog])

  return (
    <div
      ref={containerRef}
      data-ext-dialog={dialog.id}
      data-ext-id={dialog.extensionId}
      className="min-h-0 flex-1 overflow-y-auto px-6 py-5"
    />
  )
}

function ExtensionCommandPalette({
  commands
}: {
  commands: readonly RegisteredCommand[]
}): JSX.Element {
  const { t } = useTranslation()
  const host = useExtensionHost()
  const [open, setOpen] = useState<boolean>(false)
  const [query, setQuery] = useState<string>('')
  const [activeIndex, setActiveIndex] = useState<number>(0)

  const filtered: readonly RegisteredCommand[] = useMemo((): readonly RegisteredCommand[] => {
    const q: string = query.trim().toLocaleLowerCase()
    if (!q) return commands
    return commands.filter((cmd: RegisteredCommand): boolean =>
      `${cmd.title} ${cmd.description ?? ''} ${cmd.extensionId} ${cmd.name}`
        .toLocaleLowerCase()
        .includes(q)
    )
  }, [commands, query])

  const clampedIndex: number =
    filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1)

  const runCommand = useCallback(
    (command: RegisteredCommand): void => {
      setOpen(false)
      void host.executeCommand(command.id).catch((error: unknown): void => {
        logger.error('extensions.palette_command_failed', {
          commandId: command.id,
          error: describeError(error)
        })
      })
    },
    [host]
  )

  useEffect((): (() => void) => {
    function onExtensionShortcut(event: KeyboardEvent): void {
      if (event.defaultPrevented) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
      )
        return
      const matches: readonly RegisteredCommand[] = commands.filter((command): boolean =>
        command.shortcut ? matchesExtensionShortcut(event, command.shortcut) : false
      )
      if (matches.length !== 1) return
      event.preventDefault()
      runCommand(matches[0])
    }
    window.addEventListener('keydown', onExtensionShortcut)
    return (): void => window.removeEventListener('keydown', onExtensionShortcut)
  }, [commands, runCommand])

  useEffect((): (() => void) => {
    function onKeyDown(event: KeyboardEvent): void {
      if (
        !event.defaultPrevented &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === 'k'
      ) {
        if (commands.length === 0) return
        event.preventDefault()
        setOpen((prev: boolean): boolean => {
          const next = !prev
          if (next) {
            setQuery('')
            setActiveIndex(0)
          }
          return next
        })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return (): void => window.removeEventListener('keydown', onKeyDown)
  }, [commands.length])

  function handleInputKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (filtered.length > 0) {
        setActiveIndex((idx: number): number => (idx + 1) % filtered.length)
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (filtered.length > 0) {
        setActiveIndex((idx: number): number => (idx - 1 + filtered.length) % filtered.length)
      }
    } else if (event.key === 'Enter') {
      event.preventDefault()
      const target: RegisteredCommand | undefined = filtered[clampedIndex]
      if (target) runCommand(target)
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="gap-0 overflow-hidden p-0 sm:max-w-lg">
        <DialogHeader className="sr-only">
          <DialogTitle>{t('extensions.commandPaletteTitle')}</DialogTitle>
          <DialogDescription>{t('extensions.commandPalettePlaceholder')}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2 border-b px-3.5 py-2.5">
          <Search className="size-4 shrink-0 text-muted-foreground" />
          <Input
            autoFocus
            value={query}
            onChange={(event): void => {
              setQuery(event.target.value)
              setActiveIndex(0)
            }}
            onKeyDown={handleInputKeyDown}
            placeholder={t('extensions.commandPalettePlaceholder')}
            className="h-8 border-0 bg-transparent px-0 text-sm shadow-none focus-visible:ring-0"
          />
        </div>
        <div className="max-h-72 overflow-y-auto p-1.5">
          {filtered.length === 0 ? (
            <div className="px-3 py-8 text-center text-xs text-muted-foreground">
              {t('extensions.commandPaletteEmpty')}
            </div>
          ) : (
            filtered.map((command: RegisteredCommand, index: number): JSX.Element => {
              const selected: boolean = index === clampedIndex
              return (
                <button
                  key={command.id}
                  type="button"
                  onMouseEnter={(): void => setActiveIndex(index)}
                  onClick={(): void => runCommand(command)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors duration-150 ease-out motion-reduce:transition-none',
                    selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/50'
                  )}
                >
                  <Command className="size-3.5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{command.title}</p>
                    {command.description ? (
                      <p className="truncate text-xs text-muted-foreground">
                        {command.description}
                      </p>
                    ) : null}
                  </div>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                    {command.extensionId}
                  </span>
                </button>
              )
            })
          )}
        </div>
      </DialogContent>
    </Dialog>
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
  const ctrl: boolean = expectsPrimary ? event.ctrlKey || event.metaKey : event.ctrlKey
  const meta: boolean = expectsPrimary ? event.ctrlKey || event.metaKey : event.metaKey
  const ctrlMatches: boolean = expectsPrimary || ctrl === expectsCtrl
  const metaMatches: boolean = expectsPrimary || meta === expectsMeta
  return (
    ctrlMatches &&
    metaMatches &&
    event.altKey === expectsAlt &&
    event.shiftKey === expectsShift &&
    event.key.toLowerCase() === key
  )
}
