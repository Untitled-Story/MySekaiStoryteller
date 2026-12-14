import type { JSX, ReactNode } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, ExternalLink, Search } from 'lucide-react'
import { openUrl } from '@tauri-apps/plugin-opener'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/Dialog'
import { Input } from '@/components/ui/Input'
import { loadThirdPartyLicenses } from '@/lib/loadThirdPartyLicenses'
import { cn } from '@/lib/style'
import type { ThirdPartyLicenses, ThirdPartyPackage } from '@/types/thirdPartyLicenses'

const EXPAND_DURATION_MS: number = 200

type OpenSourceLicensesDialogProps = {
  /** The control that opens the dialog; the dialog returns focus to it when it closes. */
  trigger: ReactNode
}

function packageKey(pkg: ThirdPartyPackage): string {
  return `${pkg.source}:${pkg.name}@${pkg.version}`
}

/** Lists the third-party software bundled with the app and the license of each package. */
export function OpenSourceLicensesDialog({ trigger }: OpenSourceLicensesDialogProps): JSX.Element {
  const { t } = useTranslation()
  const [open, setOpen] = useState<boolean>(false)
  const [licenses, setLicenses] = useState<ThirdPartyLicenses | null>(null)
  const [loadFailed, setLoadFailed] = useState<boolean>(false)
  const [query, setQuery] = useState<string>('')
  const [expandedKey, setExpandedKey] = useState<string | null>(null)

  useEffect((): (() => void) | void => {
    if (!open || licenses) return
    let cancelled: boolean = false
    setLoadFailed(false)
    loadThirdPartyLicenses()
      .then((loaded: ThirdPartyLicenses): void => {
        if (!cancelled) setLicenses(loaded)
      })
      .catch((): void => {
        if (!cancelled) setLoadFailed(true)
      })
    return (): void => {
      cancelled = true
    }
  }, [open, licenses])

  const matches: ThirdPartyPackage[] = useMemo((): ThirdPartyPackage[] => {
    if (!licenses) return []
    const needle: string = query.trim().toLowerCase()
    if (!needle) return licenses.packages
    return licenses.packages.filter(
      (pkg: ThirdPartyPackage): boolean =>
        pkg.name.toLowerCase().includes(needle) || pkg.license.toLowerCase().includes(needle)
    )
  }, [licenses, query])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="flex h-[min(85dvh,42rem)] min-w-0 flex-col gap-3 overflow-hidden select-none sm:max-w-2xl sm:overflow-hidden">
        <DialogHeader className="pr-6">
          <DialogTitle>{t('about.openSourceLicenses')}</DialogTitle>
          <DialogDescription>{t('about.licensesDescription')}</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(event: React.ChangeEvent<HTMLInputElement>): void =>
              setQuery(event.target.value)
            }
            placeholder={t('about.licensesSearch')}
            aria-label={t('about.licensesSearch')}
            className="pl-9"
          />
        </div>
        {/* Always mounted so assistive technology announces the result count, an empty search and a
            failed load; the visible messages in the list below are not live regions. */}
        <p role="status" className="h-4 text-xs text-muted-foreground">
          {licenses ? t('about.licensesCount', { count: matches.length }) : null}
          <span className="sr-only">
            {loadFailed
              ? t('about.licensesLoadFailed')
              : !licenses
                ? t('about.licensesLoading')
                : matches.length === 0
                  ? t('about.licensesEmpty')
                  : null}
          </span>
        </p>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-md border scrollbar-thin scrollbar-thumb-muted-foreground/30 scrollbar-track-transparent">
          {loadFailed ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {t('about.licensesLoadFailed')}
            </p>
          ) : !licenses ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {t('about.licensesLoading')}
            </p>
          ) : matches.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {t('about.licensesEmpty')}
            </p>
          ) : (
            <ul className="divide-y">
              {matches.map((pkg: ThirdPartyPackage): JSX.Element => {
                const key: string = packageKey(pkg)
                return (
                  <LicenseRow
                    key={key}
                    pkg={pkg}
                    text={pkg.text ? licenses.texts[pkg.text] : undefined}
                    expanded={expandedKey === key}
                    onToggle={(): void => setExpandedKey(expandedKey === key ? null : key)}
                  />
                )
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

type LicenseRowProps = {
  pkg: ThirdPartyPackage
  text: string | undefined
  expanded: boolean
  onToggle: () => void
}

function LicenseRow({ pkg, text, expanded, onToggle }: LicenseRowProps): JSX.Element {
  const { t } = useTranslation()
  // The license text stays unmounted until a row is opened, and is dropped again once the
  // collapse has finished, so hundreds of rows never carry their full text.
  const [rendered, setRendered] = useState<boolean>(expanded)
  const [visible, setVisible] = useState<boolean>(false)

  useEffect((): (() => void) => {
    if (expanded) {
      setRendered(true)
      // Wait two frames so the collapsed state is painted before it grows.
      let inner: number = 0
      const outer: number = window.requestAnimationFrame((): void => {
        inner = window.requestAnimationFrame((): void => setVisible(true))
      })
      return (): void => {
        window.cancelAnimationFrame(outer)
        window.cancelAnimationFrame(inner)
      }
    }
    setVisible(false)
    const timer: number = window.setTimeout((): void => setRendered(false), EXPAND_DURATION_MS)
    return (): void => window.clearTimeout(timer)
  }, [expanded])

  const url: string | undefined = pkg.url

  return (
    <li>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        className="flex w-full items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-accent/50 focus-visible:bg-accent/50 focus-visible:outline-none motion-reduce:transition-none"
      >
        <ChevronRight
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out motion-reduce:transition-none',
            expanded && 'rotate-90'
          )}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 truncate text-sm font-medium">{pkg.name}</span>
            {pkg.version ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {pkg.version}
              </span>
            ) : null}
          </span>
          <span className="block truncate text-xs text-muted-foreground">{pkg.license}</span>
        </span>
      </button>
      <div
        className={cn(
          'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
          visible ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
        )}
      >
        <div className="min-h-0 overflow-hidden">
          {rendered ? (
            <div className="space-y-3 px-3 pt-1 pb-3">
              {text ? (
                <pre className="max-h-64 overflow-auto rounded-md bg-muted/50 p-3 font-mono text-xs leading-5 break-words whitespace-pre-wrap select-text">
                  {text}
                </pre>
              ) : (
                <p className="text-xs leading-5 text-muted-foreground">
                  {t('about.licensesNoFile')}
                </p>
              )}
              {url ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={(): void => {
                    void openUrl(url)
                  }}
                >
                  <ExternalLink />
                  {t('about.licensesOpenProject')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </li>
  )
}
