import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react'
import { ArrowUpCircle, X } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { describeError, logger } from '@/lib/logger'
import { cn } from '@/lib/style'
import { useUpdates } from '@/windows/main/hooks/useUpdates'

const EXIT_DURATION_MS: number = 200
const TOAST_GAP_PX: number = 12

export function UpdateNotice(): JSX.Element | null {
  const { t } = useTranslation()
  const { update, noticeVisible, dismissNotice, skipUpdate } = useUpdates()
  const [mounted, setMounted] = useState<boolean>(noticeVisible)
  const noticeRef = useRef<HTMLDivElement>(null)
  // Rendered, including during the exit animation, so toasts stay clear of it until it is gone.
  const present: boolean = mounted && update !== null

  useEffect((): (() => void) | void => {
    if (noticeVisible) {
      setMounted(true)
      return
    }
    const timer: number = window.setTimeout((): void => setMounted(false), EXIT_DURATION_MS)
    return (): void => window.clearTimeout(timer)
  }, [noticeVisible])

  // Toasts share this corner, so tell them where the notice starts. Its bottom edge depends on the
  // layout (it clears the bottom nav below the md breakpoint), so publish the edge, not the height.
  useLayoutEffect((): (() => void) | void => {
    const element: HTMLDivElement | null = noticeRef.current
    if (!present || !element) return
    const root: HTMLElement = document.documentElement
    const publish = (): void => {
      const bottom: number = Number.parseFloat(getComputedStyle(element).bottom) || 0
      root.style.setProperty(
        '--update-notice-top',
        `${bottom + element.offsetHeight + TOAST_GAP_PX}px`
      )
    }
    publish()
    const observer: ResizeObserver = new ResizeObserver(publish)
    observer.observe(element)
    window.addEventListener('resize', publish)
    return (): void => {
      observer.disconnect()
      window.removeEventListener('resize', publish)
      root.style.removeProperty('--update-notice-top')
    }
  }, [present])

  if (!mounted || !update) return null

  const handleView = (): void => {
    // Keep the notice when the page cannot be opened so the user can try again.
    openUrl(update.url)
      .then(dismissNotice)
      .catch((error: unknown): void => {
        logger.error('updates.open_release_failed', { error: describeError(error) })
      })
  }

  return (
    <div
      ref={noticeRef}
      role="status"
      data-state={noticeVisible ? 'open' : 'closed'}
      className={cn(
        'fixed right-4 bottom-[calc(5.5rem+env(safe-area-inset-bottom))] left-4 z-[100] flex items-start gap-3 rounded-md border border-cyan-500/35 bg-popover px-4 py-3 text-popover-foreground shadow-lg duration-200 ease-out sm:right-6 md:bottom-6 sm:left-auto sm:w-96',
        'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-2',
        'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-bottom-2 data-[state=closed]:fill-mode-forwards',
        'motion-reduce:animate-none'
      )}
    >
      <ArrowUpCircle className="mt-0.5 size-4 shrink-0 text-cyan-600 dark:text-cyan-400" />
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-5 font-medium">
          {t('updates.available', { version: update.version })}
        </p>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
          {t('updates.current', { version: __APP_VERSION__ })}
        </p>
        <div className="mt-2.5 flex flex-wrap gap-2">
          <Button size="sm" onClick={handleView}>
            {t('updates.view')}
          </Button>
          <Button size="sm" variant="ghost" onClick={skipUpdate}>
            {t('updates.skip')}
          </Button>
        </div>
      </div>
      <button
        type="button"
        aria-label={t('updates.later')}
        title={t('updates.later')}
        onClick={dismissNotice}
        className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <X className="size-3.5" />
      </button>
    </div>
  )
}
