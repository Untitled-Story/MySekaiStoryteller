import type { CSSProperties, JSX } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Scale, Sparkles } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import logo from '@/assets/logo.png'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { isMobileRuntime } from '@/lib/platform'
import { cn } from '@/lib/style'
import { OpenSourceLicensesDialog } from '../components/OpenSourceLicensesDialog'
import {
  advanceCornerTapState,
  advanceKonamiBuffer,
  classifyViewportTapZone,
  createInitialCornerTapState,
  EASTER_EGG_PHRASE,
  type CornerTapState,
  type CornerTapStepResult,
  type KonamiStepResult,
  type TapZone
} from './aboutEasterEgg'

type ProjectLink = {
  name: string
  url: string
}

type Acknowledgement = ProjectLink & {
  /** Locale key of a note that explains how the project is used. */
  noteKey?: 'about.acknowledgementsSekaiBest'
}

const ACKNOWLEDGEMENTS: readonly Acknowledgement[] = [
  { name: 'Sekai-World/sekai-viewer', url: 'https://github.com/Sekai-World/sekai-viewer' },
  {
    name: 'sekai.best',
    url: 'https://sekai.best',
    noteKey: 'about.acknowledgementsSekaiBest'
  },
  {
    name: 'lezzthanthree/SEKAI-Stories',
    url: 'https://github.com/lezzthanthree/SEKAI-Stories'
  }
]

const BUILT_WITH: readonly ProjectLink[] = [
  { name: 'Tauri', url: 'https://tauri.app' },
  { name: 'React', url: 'https://react.dev' },
  { name: 'PixiJS', url: 'https://pixijs.com' },
  {
    name: 'untitled-pixi-live2d-engine',
    url: 'https://github.com/Untitled-Story/untitled-pixi-live2d-engine'
  },
  { name: 'Live2D Cubism SDK', url: 'https://www.live2d.com/en/sdk/' }
]

function ExternalLinkText({ name, url }: ProjectLink): JSX.Element {
  return (
    <a
      href={url}
      onClick={(event: React.MouseEvent<HTMLAnchorElement>): void => {
        event.preventDefault()
        void openUrl(url)
      }}
      className="font-medium text-foreground underline decoration-muted-foreground/40 underline-offset-4 outline-none hover:decoration-foreground focus-visible:decoration-foreground"
    >
      {name}
    </a>
  )
}

const EASTER_EGG_ROWS: readonly number[] = Array.from(
  { length: 40 },
  (_value: unknown, index: number): number => index
)
const EASTER_EGG_COPIES_PER_HALF: readonly number[] = [0, 1, 2, 3, 4, 5]
const MAX_TAP_SLOP_PX: number = 16

function isTextInputOrDialogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')
  )
}

function isInteractiveOrDialogTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(
    target.closest('a, button, input, textarea, select, [contenteditable="true"], [role="dialog"]')
  )
}

function WhiteMistEasterEggOverlay({
  onDismiss,
  dismissHint
}: {
  onDismiss: () => void
  dismissHint: string
}): JSX.Element {
  const [closing, setClosing] = useState<boolean>(false)
  // Ignore the synthetic `click` that follows the triggering 5th `pointerup` on touch/mobile.
  const armedForClickDismissRef = useRef<boolean>(false)

  const beginDismiss = useCallback((): void => {
    setClosing(true)
  }, [])

  useEffect((): (() => void) | undefined => {
    if (!closing) return undefined
    const timer: number = window.setTimeout(onDismiss, 150)
    return (): void => window.clearTimeout(timer)
  }, [closing, onDismiss])

  useEffect((): (() => void) => {
    function handleKeyDown(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      beginDismiss()
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return (): void => window.removeEventListener('keydown', handleKeyDown, true)
  }, [beginDismiss])

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={EASTER_EGG_PHRASE}
      onPointerDown={(): void => {
        armedForClickDismissRef.current = true
      }}
      onClick={(): void => {
        if (!armedForClickDismissRef.current) return
        beginDismiss()
      }}
      className={cn(
        'fixed inset-0 z-[999] flex cursor-pointer items-center justify-center overflow-hidden bg-background text-foreground select-none animate-in fade-in-0 duration-150 transition-opacity motion-reduce:animate-none motion-reduce:transition-none',
        closing ? 'opacity-0' : 'opacity-100'
      )}
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute top-1/2 left-1/2 flex h-[220vmax] w-[220vmax] -translate-x-1/2 -translate-y-1/2 -rotate-[22deg] flex-col justify-center gap-6"
      >
        {EASTER_EGG_ROWS.map((rowIndex: number): JSX.Element => {
          const reverse: boolean = rowIndex % 2 === 1
          const durationSec: number = 18 + (rowIndex % 4) * 3
          const rowStyle: CSSProperties = {
            ['--marquee-duration' as string]: `${durationSec}s`
          }
          return (
            <div key={rowIndex} className="flex w-max whitespace-nowrap">
              <div
                style={rowStyle}
                className={cn(
                  'flex w-max shrink-0 items-center',
                  reverse ? 'whitemist-marquee-right' : 'whitemist-marquee-left'
                )}
              >
                {[0, 1].map(
                  (half: number): JSX.Element => (
                    <div key={half} className="flex shrink-0 items-center">
                      {EASTER_EGG_COPIES_PER_HALF.map(
                        (copyIndex: number): JSX.Element => (
                          <span
                            key={copyIndex}
                            className={cn(
                              'mx-6 text-3xl font-bold tracking-[-0.02em] sm:text-5xl',
                              reverse ? 'text-foreground/35' : 'text-foreground/90'
                            )}
                          >
                            {EASTER_EGG_PHRASE}
                          </span>
                        )
                      )}
                    </div>
                  )
                )}
              </div>
            </div>
          )
        })}
      </div>

      <span className="pointer-events-none absolute bottom-6 left-1/2 -translate-x-1/2 rounded-full border bg-popover/90 px-3.5 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
        {dismissHint}
      </span>
    </div>,
    document.body
  )
}

export default function AboutPage(): JSX.Element {
  const { t } = useTranslation()
  const mobileRuntime: boolean = isMobileRuntime()
  const [easterEggOpen, setEasterEggOpen] = useState<boolean>(false)
  const konamiBufferRef = useRef<readonly string[]>([])
  const cornerTapStateRef = useRef<CornerTapState>(createInitialCornerTapState())
  const pointerDownPosRef = useRef<{ pointerId: number; x: number; y: number } | null>(null)

  useEffect((): (() => void) | undefined => {
    if (easterEggOpen) return undefined

    function handleKeyDown(event: KeyboardEvent): void {
      if (event.ctrlKey || event.metaKey || event.altKey || event.repeat || event.isComposing) {
        return
      }
      if (isTextInputOrDialogTarget(event.target)) return

      const result: KonamiStepResult = advanceKonamiBuffer(konamiBufferRef.current, event.code)
      konamiBufferRef.current = result.nextBuffer
      if (result.triggered) {
        event.preventDefault()
        setEasterEggOpen(true)
      }
    }

    function handlePointerDown(event: PointerEvent): void {
      if (!event.isPrimary) return
      if (!mobileRuntime && event.pointerType !== 'touch') return
      if (isInteractiveOrDialogTarget(event.target)) {
        pointerDownPosRef.current = null
        return
      }
      pointerDownPosRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY
      }
    }

    function handlePointerUp(event: PointerEvent): void {
      if (!event.isPrimary) return
      if (!mobileRuntime && event.pointerType !== 'touch') return
      const downPos: { pointerId: number; x: number; y: number } | null = pointerDownPosRef.current
      pointerDownPosRef.current = null
      if (!downPos || downPos.pointerId !== event.pointerId) return
      if (Math.hypot(event.clientX - downPos.x, event.clientY - downPos.y) > MAX_TAP_SLOP_PX) {
        return
      }
      if (isInteractiveOrDialogTarget(event.target)) return

      const zone: TapZone | null = classifyViewportTapZone(
        event.clientX,
        event.clientY,
        window.innerWidth,
        window.innerHeight
      )
      const result: CornerTapStepResult = advanceCornerTapState(
        cornerTapStateRef.current,
        zone,
        Date.now()
      )
      cornerTapStateRef.current = result.nextState
      if (result.triggered) {
        setEasterEggOpen(true)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('pointerup', handlePointerUp)
    return (): void => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('pointerup', handlePointerUp)
    }
  }, [easterEggOpen, mobileRuntime])

  const dismissEasterEgg = useCallback((): void => {
    konamiBufferRef.current = []
    cornerTapStateRef.current = createInitialCornerTapState()
    setEasterEggOpen(false)
  }, [])

  return (
    <div
      className={cn(
        'relative h-full overflow-y-auto overscroll-none bg-background select-none scrollbar-thin scrollbar-thumb-muted-foreground/30 scrollbar-track-transparent',
        mobileRuntime && 'mobile-page-scrollbar'
      )}
    >
      <div className="relative mx-auto flex min-h-full w-full max-w-5xl flex-col px-6 py-10 pb-12 sm:px-10 sm:py-12">
        <section className="flex flex-col items-center text-center">
          <div className="mb-5 flex size-24 items-center justify-center rounded-[28%] border bg-card shadow-sm">
            <img
              src={logo}
              draggable={false}
              alt={t('common.appLogo')}
              className="size-20 object-contain"
            />
          </div>
          <div className="flex items-center gap-2 rounded-full border bg-background px-3 py-1 text-[11px] font-medium tracking-[0.16em] text-muted-foreground">
            <Sparkles className="size-3 text-cyan-500" />
            BUILD {__APP_VERSION__}
          </div>
          <h1 className="mt-4 text-3xl font-semibold tracking-[-0.035em]">{t('about.appName')}</h1>
          <p className="mt-2 text-xs tracking-[0.18em] text-muted-foreground">
            {t('about.byline')}
          </p>
          <p className="mt-8 max-w-md text-sm leading-7 text-muted-foreground">
            {t('about.dedication')}
          </p>
        </section>

        <section className="mx-auto mt-12 flex w-full max-w-md flex-col items-center gap-6 text-center">
          <div className="w-full">
            <h2 className="text-xs font-medium tracking-[0.18em] text-muted-foreground uppercase">
              {t('about.acknowledgements')}
            </h2>
            <ul className="mt-4 space-y-3 text-sm leading-6">
              {ACKNOWLEDGEMENTS.map(
                (item: Acknowledgement): JSX.Element => (
                  <li key={item.url}>
                    <ExternalLinkText name={item.name} url={item.url} />
                    {item.noteKey ? (
                      <p className="text-xs leading-5 text-muted-foreground">{t(item.noteKey)}</p>
                    ) : null}
                  </li>
                )
              )}
            </ul>
          </div>

          <div className="w-full">
            <h2 className="text-xs font-medium tracking-[0.18em] text-muted-foreground uppercase">
              {t('about.acknowledgementsBuiltWith')}
            </h2>
            <ul className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-sm leading-6">
              {BUILT_WITH.map(
                (item: ProjectLink): JSX.Element => (
                  <li key={item.url}>
                    <ExternalLinkText name={item.name} url={item.url} />
                  </li>
                )
              )}
            </ul>
          </div>

          <p className="text-xs leading-5 text-muted-foreground">
            {t('about.acknowledgementsEveryone')}
          </p>

          <OpenSourceLicensesDialog
            trigger={
              <Button variant="outline" size="sm" className="mt-2">
                <Scale />
                {t('about.openSourceLicenses')}
              </Button>
            }
          />
        </section>
      </div>
      {easterEggOpen ? (
        <WhiteMistEasterEggOverlay
          onDismiss={dismissEasterEgg}
          dismissHint={t('about.easterEggDismissHint')}
        />
      ) : null}
    </div>
  )
}
