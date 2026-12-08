import type { JSX } from 'react'
import { useLayoutEffect, useMemo, useRef } from 'react'
import { useParams } from 'react-router'
import { useTranslation } from 'react-i18next'
import { describeError, logger } from '@/lib/logger'
import { useExtensionHost, useExtensionSnapshot } from './hooks'
import type { DisposeFn, ExtensionPageContext, RegisteredPage } from './types'

export function ExtensionPageView(): JSX.Element {
  const { t } = useTranslation()
  const { extensionId = '', pageName = '' } = useParams<{
    extensionId: string
    pageName: string
  }>()
  const host = useExtensionHost()
  const snapshot = useExtensionSnapshot()
  const containerRef = useRef<HTMLDivElement | null>(null)

  const page: RegisteredPage | undefined = useMemo(
    (): RegisteredPage | undefined =>
      snapshot.pages.find(
        (candidate: RegisteredPage): boolean =>
          candidate.extensionId === extensionId && candidate.name === pageName
      ),
    [snapshot.pages, extensionId, pageName]
  )

  useLayoutEffect((): (() => void) => {
    const container: HTMLDivElement | null = containerRef.current
    if (!container || !page) return (): void => undefined

    const context: ExtensionPageContext = {
      pageId: page.id,
      extensionId: page.extensionId,
      window: snapshot.window
    }

    let cleanup: DisposeFn | void
    try {
      cleanup = page.mount(container, context)
    } catch (error: unknown) {
      logger.error('extensions.page_mount_failed', {
        extensionId: page.extensionId,
        pageId: page.id,
        error: describeError(error)
      })
    }

    return (): void => {
      try {
        if (typeof cleanup === 'function') cleanup()
      } catch (error: unknown) {
        logger.warn('extensions.page_unmount_failed', {
          extensionId: page.extensionId,
          pageId: page.id,
          error: describeError(error)
        })
      }
      container.replaceChildren()
    }
  }, [host, page, snapshot.window])

  if (!snapshot.initialized) {
    return <div className="h-full w-full bg-background" />
  }

  if (!page) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none">
        {t('extensions.pageNotFound')}
      </div>
    )
  }

  return (
    <div
      key={page.id}
      ref={containerRef}
      data-ext-page={page.id}
      data-ext-id={page.extensionId}
      className="h-full w-full overflow-auto bg-background animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none"
    />
  )
}
