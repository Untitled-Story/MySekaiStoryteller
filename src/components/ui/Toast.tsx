import type { JSX } from 'react'
import { useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, Info, X, XCircle, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/style'

type ToastVariant = 'success' | 'error' | 'info' | 'warning'

type ToastProps = {
  message: string
  variant: ToastVariant
  onDismiss: () => void
  closeLabel: string
  duration?: number
}

export function Toast({
  message,
  variant,
  onDismiss,
  closeLabel,
  duration = 3200
}: ToastProps): JSX.Element {
  const [closing, setClosing] = useState<boolean>(false)

  useEffect((): (() => void) => {
    const closeTimer: number = window.setTimeout((): void => setClosing(true), duration)
    return (): void => window.clearTimeout(closeTimer)
  }, [duration])

  useEffect((): (() => void) | void => {
    if (!closing) return
    const dismissTimer: number = window.setTimeout(onDismiss, 180)
    return (): void => window.clearTimeout(dismissTimer)
  }, [closing, onDismiss])

  const Icon: LucideIcon =
    variant === 'success'
      ? CheckCircle2
      : variant === 'error'
        ? XCircle
        : variant === 'warning'
          ? AlertTriangle
          : Info

  return (
    <div
      role={variant === 'error' ? 'alert' : 'status'}
      className={cn(
        'fixed right-6 bottom-[max(var(--toast-bottom,1.5rem),var(--update-notice-top,0px))] z-[100] flex w-[min(24rem,calc(100vw-3rem))] items-start gap-3 rounded-md border bg-popover px-4 py-3 text-popover-foreground shadow-lg transition-all duration-200 motion-reduce:transition-none',
        variant === 'success'
          ? 'border-emerald-500/35'
          : variant === 'error'
            ? 'border-destructive/35'
            : variant === 'warning'
              ? 'border-amber-500/40'
              : 'border-blue-500/35',
        closing ? 'translate-y-2 opacity-0' : 'translate-y-0 opacity-100'
      )}
    >
      <Icon
        className={cn(
          'mt-0.5 size-4 shrink-0',
          variant === 'success'
            ? 'text-emerald-600 dark:text-emerald-400'
            : variant === 'error'
              ? 'text-destructive'
              : variant === 'warning'
                ? 'text-amber-600 dark:text-amber-400'
                : 'text-blue-600 dark:text-blue-400'
        )}
      />
      <p className="min-w-0 flex-1 text-sm leading-5 break-words">{message}</p>
      <button
        type="button"
        aria-label={closeLabel}
        title={closeLabel}
        onClick={(): void => setClosing(true)}
        className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}

export type { ToastVariant }
