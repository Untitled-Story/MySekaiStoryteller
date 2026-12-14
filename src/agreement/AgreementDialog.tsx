import type { JSX } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import { cn } from '@/lib/style'
import {
  AGREEMENT_LANGUAGES,
  agreementLabel,
  agreementMarkdown,
  defaultAgreementLanguage,
  isInAppLanguage,
  type AgreementLanguage
} from './agreement'
import { parseAgreementBlocks, type AgreementBlock, type InlinePart } from './agreementMarkdown'

/** How close to the end of the text counts as having reached it, in pixels. */
const END_TOLERANCE_PX: number = 8

/**
 * The agreement of this build, which has to be read to the end before it can be accepted. There
 * is no way to decline here: someone who does not agree closes the app and does not use it.
 */
export function AgreementDialog({ onAccept }: { onAccept: () => void }): JSX.Element {
  const { t, i18n } = useTranslation()
  // The dialog content is mounted in a portal after this component, so the scroll area is kept in
  // state: an effect only sees it once it exists.
  const [scrollArea, setScrollArea] = useState<HTMLDivElement | null>(null)
  const [reachedEnd, setReachedEnd] = useState<boolean>(false)
  // The agreement starts in the app's language, and can be read in any edition there is. Changing
  // the app's language is not possible before the agreement is accepted.
  const [language, setLanguage] = useState<AgreementLanguage>(
    (): AgreementLanguage => defaultAgreementLanguage(i18n.language)
  )
  const blocks: AgreementBlock[] = useMemo(
    (): AgreementBlock[] => parseAgreementBlocks(agreementMarkdown(language)),
    [language]
  )

  // What was read to the end counts only for the edition that was read.
  function chooseLanguage(next: AgreementLanguage): void {
    if (next === language) return
    setLanguage(next)
    setReachedEnd(false)
    scrollArea?.scrollTo({ top: 0 })
  }

  useEffect((): (() => void) | void => {
    const area: HTMLDivElement | null = scrollArea
    if (!area) return

    function check(): void {
      if (!area) return
      const remaining: number = area.scrollHeight - area.scrollTop - area.clientHeight
      if (remaining <= END_TOLERANCE_PX) setReachedEnd(true)
    }

    // The whole text can fit without scrolling, and the area can change size on its own.
    check()
    area.addEventListener('scroll', check, { passive: true })
    const observer: ResizeObserver = new ResizeObserver(check)
    observer.observe(area)
    return (): void => {
      area.removeEventListener('scroll', check)
      observer.disconnect()
    }
  }, [scrollArea, blocks])

  return (
    <Dialog open onOpenChange={(): void => undefined}>
      <DialogContent
        showCloseButton={false}
        className="flex max-h-[92dvh] max-w-2xl min-w-0 select-none flex-col gap-4"
        onEscapeKeyDown={(event: KeyboardEvent): void => event.preventDefault()}
        onPointerDownOutside={(event: Event): void => event.preventDefault()}
        onInteractOutside={(event: Event): void => event.preventDefault()}
      >
        <DialogHeader className="min-w-0 text-left">
          <DialogTitle>{t('agreement.title')}</DialogTitle>
          <DialogDescription>
            {t('agreement.intro')}
            {isInAppLanguage(language, i18n.language) ? '' : ` ${t('agreement.languageNote')}`}
          </DialogDescription>
        </DialogHeader>

        <div
          role="group"
          aria-label={t('agreement.languageSwitch')}
          className="flex items-center gap-1.5"
        >
          {AGREEMENT_LANGUAGES.map(
            (option: AgreementLanguage): JSX.Element => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={option === language ? 'default' : 'outline'}
                aria-pressed={option === language}
                className="transition-colors motion-reduce:transition-none"
                onClick={(): void => chooseLanguage(option)}
              >
                {agreementLabel(option)}
              </Button>
            )
          )}
        </div>

        <div
          ref={setScrollArea}
          lang={language}
          tabIndex={0}
          className="h-[min(56dvh,30rem)] min-h-0 overflow-y-auto overscroll-contain rounded-lg border bg-muted/30 px-4 py-3 select-text outline-none scrollbar-thin scrollbar-thumb-muted-foreground/30 scrollbar-track-transparent focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <AgreementContent blocks={blocks} />
        </div>

        <DialogFooter className="items-center gap-3 sm:justify-between">
          <div className="min-w-0 space-y-0.5 text-xs text-muted-foreground">
            <p
              aria-live="polite"
              className={cn(
                'transition-colors duration-150 motion-reduce:transition-none',
                reachedEnd && 'text-foreground'
              )}
            >
              {reachedEnd ? t('agreement.readHint') : t('agreement.scrollHint')}
            </p>
            <p>{t('agreement.declineHint')}</p>
          </div>
          <Button type="button" disabled={!reachedEnd} onClick={onAccept}>
            {t('agreement.agree')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function AgreementContent({ blocks }: { blocks: readonly AgreementBlock[] }): JSX.Element {
  return (
    <div className="space-y-3 text-sm leading-6">
      {blocks.map((block: AgreementBlock, index: number): JSX.Element => {
        switch (block.kind) {
          case 'heading':
            return block.level === 1 ? (
              <h2 key={index} className="text-base font-semibold">
                <Inline parts={block.parts} />
              </h2>
            ) : block.level === 2 ? (
              <h3 key={index} className="pt-3 text-sm font-semibold">
                <Inline parts={block.parts} />
              </h3>
            ) : (
              <h4 key={index} className="pt-1 text-sm font-medium">
                <Inline parts={block.parts} />
              </h4>
            )
          case 'list': {
            const ListTag: 'ol' | 'ul' = block.ordered ? 'ol' : 'ul'
            return (
              <ListTag
                key={index}
                className={cn('space-y-1 pl-5', block.ordered ? 'list-decimal' : 'list-disc')}
              >
                {block.items.map(
                  (item: InlinePart[], itemIndex: number): JSX.Element => (
                    <li key={itemIndex}>
                      <Inline parts={item} />
                    </li>
                  )
                )}
              </ListTag>
            )
          }
          case 'paragraph':
            return (
              <p key={index} className="text-muted-foreground">
                <Inline parts={block.parts} />
              </p>
            )
        }
      })}
    </div>
  )
}

function Inline({ parts }: { parts: readonly InlinePart[] }): JSX.Element {
  return (
    <>
      {parts.map((part: InlinePart, index: number): JSX.Element => {
        switch (part.kind) {
          case 'code':
            return (
              <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">
                {part.text}
              </code>
            )
          case 'bold':
            return <strong key={index}>{part.text}</strong>
          case 'link':
            // Only web addresses are links; a path inside the repository has nothing to open here.
            return /^https?:\/\//.test(part.url) ? (
              <a
                key={index}
                href={part.url}
                className="text-primary underline underline-offset-2"
                onClick={(event): void => {
                  event.preventDefault()
                  void openUrl(part.url)
                }}
              >
                {part.text}
              </a>
            ) : (
              <span key={index}>{part.text}</span>
            )
          case 'text':
            return <span key={index}>{part.text}</span>
        }
      })}
    </>
  )
}
