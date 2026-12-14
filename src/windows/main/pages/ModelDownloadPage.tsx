import type { ChangeEvent, JSX } from 'react'
import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Box, Check, Download, Eye, LoaderCircle, RefreshCw, Search } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Toast, type ToastVariant } from '@/components/ui/Toast'
import { useViewportMode, type ViewportMode } from '@/hooks/useViewportMode'
import { errorMessage } from '@/lib/errorMessage'
import { describeError, logger } from '@/lib/logger'
import { isMobileRuntime } from '@/lib/platform'
import { cn } from '@/lib/style'
import {
  downloadSekaiModel,
  listSekaiModels,
  onSekaiModelDownloadProgress,
  prepareSekaiModelPreview,
  type SekaiModelItem
} from '@/modelDownload/api'
import { getModelRegistry } from '@/modelRegistry/api'
import type { ModelRegistry } from '@/modelRegistry/schema'
import type { SekaiPreviewState } from '@/windows/main/components/SekaiModelPreviewDialog'
import { useSpinOnce } from '@/windows/main/hooks/useSpinOnce'

// Pixi and the Live2D engine are only needed once a model is previewed.
const SekaiModelPreviewDialog = lazy(
  () => import('@/windows/main/components/SekaiModelPreviewDialog')
)

type GroupFilter = 'all' | 'main' | 'sub' | 'collabo'

type ActiveDownload = {
  kind: 'download' | 'preview'
  rowKey: string
  modelPath: string
  completed: number
  total: number
}

type PreviewTarget = {
  model: SekaiModelItem
  open: boolean
  state: SekaiPreviewState
}

type Notice = {
  id: number
  message: string
  variant: ToastVariant
}

const GROUP_FILTERS: readonly GroupFilter[] = ['all', 'main', 'sub', 'collabo']
/** Rows are mounted in batches as the list is scrolled, so opening the page stays responsive. */
const ROW_BATCH_SIZE: number = 60
/** How long the page stays blank before it shows a loading indicator. */
const LOADING_INDICATOR_DELAY_MS: number = 300

function rowKeyOf(model: SekaiModelItem): string {
  return `${model.modelPath}/${model.modelFile}`
}

/** The second path segment of a model path is its group, e.g. `v2/main/...`. */
function groupOf(model: SekaiModelItem): string {
  return model.modelPath.split('/')[1] ?? ''
}

export default function ModelDownloadPage(): JSX.Element {
  const { t } = useTranslation()
  const { spinning, spin } = useSpinOnce()
  const viewportMode: ViewportMode = useViewportMode()
  const phoneLayout: boolean = viewportMode === 'phone'
  const mobileRuntime: boolean = isMobileRuntime()

  const [models, setModels] = useState<SekaiModelItem[] | null>(null)
  const [loadFailed, setLoadFailed] = useState<boolean>(false)
  const [registryLoaded, setRegistryLoaded] = useState<boolean>(false)
  const [installedNames, setInstalledNames] = useState<ReadonlySet<string>>(new Set())
  const [query, setQuery] = useState<string>('')
  const [group, setGroup] = useState<GroupFilter>('all')
  const [renderedRows, setRenderedRows] = useState<number>(ROW_BATCH_SIZE)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const [active, setActive] = useState<ActiveDownload | null>(null)
  const [preview, setPreview] = useState<PreviewTarget | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)

  function showNotice(message: string, variant: ToastVariant): void {
    setNotice({ id: Date.now(), message, variant })
  }

  function rememberInstalled(registry: ModelRegistry): void {
    setInstalledNames(
      new Set(
        Object.values(registry.models).flatMap((entry): string[] =>
          entry.name ? [entry.name] : []
        )
      )
    )
  }

  async function loadModels(refresh: boolean): Promise<void> {
    try {
      setModels(await listSekaiModels(refresh))
      setLoadFailed(false)
    } catch (error: unknown) {
      logger.error('model_download.load_failed', { error: describeError(error) })
      setLoadFailed(true)
      showNotice(t('modelDownload.loadFailed'), 'error')
    }
  }

  useEffect((): void => {
    void loadModels(false)
    getModelRegistry()
      .then(rememberInstalled, (error: unknown): void =>
        logger.error('model_download.registry_failed', { error: describeError(error) })
      )
      .finally((): void => setRegistryLoaded(true))
    // Load once when the page opens; refreshing is an explicit action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect((): (() => void) => {
    const unlisten: Promise<() => void> = onSekaiModelDownloadProgress((progress): void =>
      setActive((current: ActiveDownload | null): ActiveDownload | null =>
        current?.modelPath === progress.modelPath
          ? { ...current, completed: progress.completed, total: progress.total }
          : current
      )
    )
    return (): void => {
      unlisten
        .then((dispose: () => void): void => dispose())
        .catch((error: unknown): void =>
          logger.warn('model_download.unlisten_failed', { error: describeError(error) })
        )
    }
  }, [])

  // Typing stays responsive because filtering follows the input a render later.
  const deferredQuery: string = useDeferredValue(query)
  const visibleModels: SekaiModelItem[] = useMemo((): SekaiModelItem[] => {
    const needle: string = deferredQuery.trim().toLowerCase()
    return (models ?? [])
      .filter(
        (model: SekaiModelItem): boolean =>
          (group === 'all' || groupOf(model) === group) &&
          (!needle ||
            model.modelName.toLowerCase().includes(needle) ||
            model.modelBase.toLowerCase().includes(needle))
      )
      .sort((left: SekaiModelItem, right: SekaiModelItem): number =>
        left.modelName.localeCompare(right.modelName)
      )
  }, [models, deferredQuery, group])

  useEffect((): void => {
    setRenderedRows(ROW_BATCH_SIZE)
  }, [deferredQuery, group])

  const hasMoreRows: boolean = renderedRows < visibleModels.length
  useEffect((): (() => void) | void => {
    const sentinel: HTMLDivElement | null = loadMoreRef.current
    if (!sentinel || !hasMoreRows) return
    const observer = new IntersectionObserver(
      (entries: IntersectionObserverEntry[]): void => {
        if (entries.some((entry: IntersectionObserverEntry): boolean => entry.isIntersecting)) {
          setRenderedRows((current: number): number => current + ROW_BATCH_SIZE)
        }
      },
      { rootMargin: '400px 0px' }
    )
    observer.observe(sentinel)
    return (): void => observer.disconnect()
  }, [hasMoreRows, renderedRows])

  async function startDownload(model: SekaiModelItem): Promise<void> {
    if (active) return

    setActive({
      kind: 'download',
      rowKey: rowKeyOf(model),
      modelPath: model.modelPath,
      completed: 0,
      total: 0
    })
    try {
      const result = await downloadSekaiModel(model)
      rememberInstalled(result.registry)
      showNotice(t('modelDownload.downloaded', { name: model.modelName }), 'success')
    } catch (error: unknown) {
      showNotice(
        t('modelDownload.downloadFailed', { error: errorMessage(error, t('common.unknownError')) }),
        'error'
      )
    } finally {
      setActive(null)
    }
  }

  async function openPreview(model: SekaiModelItem): Promise<void> {
    if (active) return

    setPreview({ model, open: true, state: { status: 'loading', completed: 0, total: 0 } })
    setActive({
      kind: 'preview',
      rowKey: rowKeyOf(model),
      modelPath: model.modelPath,
      completed: 0,
      total: 0
    })
    try {
      const result = await prepareSekaiModelPreview(model)
      setPreview((current: PreviewTarget | null): PreviewTarget | null =>
        current?.model === model
          ? { ...current, state: { status: 'ready', preview: result } }
          : current
      )
    } catch (error: unknown) {
      const message: string = t('modelDownload.previewFailed', {
        error: errorMessage(error, t('common.unknownError'))
      })
      setPreview((current: PreviewTarget | null): PreviewTarget | null =>
        current?.model === model ? { ...current, state: { status: 'error', message } } : current
      )
    } finally {
      setActive(null)
    }
  }

  function closePreview(): void {
    setPreview((current: PreviewTarget | null): PreviewTarget | null =>
      current ? { ...current, open: false } : current
    )
  }

  function groupLabel(filter: GroupFilter): string {
    switch (filter) {
      case 'main':
        return t('modelDownload.groupMain')
      case 'sub':
        return t('modelDownload.groupSub')
      case 'collabo':
        return t('modelDownload.groupCollabo')
      default:
        return t('modelDownload.groupAll')
    }
  }

  function modelGroupLabel(model: SekaiModelItem): string {
    const key: string = groupOf(model)
    return key === 'main' || key === 'sub' || key === 'collabo' ? groupLabel(key) : key
  }

  // Nothing is drawn until everything has loaded; the page then fades in as a whole.
  if (!registryLoaded || (models === null && !loadFailed)) return <LoadingIndicator />

  return (
    <div className="flex h-full animate-in select-none flex-col duration-150 fade-in-0 motion-reduce:animate-none">
      <div className={cn('shrink-0 px-8 pt-8 pb-4', phoneLayout && 'px-4 pt-5 pb-3')}>
        <div
          className={cn(
            'flex items-center justify-between gap-3',
            phoneLayout && 'flex-col items-stretch gap-4'
          )}
        >
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold">{t('modelDownload.title')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              <span
                key={models && models.length > 0 ? 'count' : 'description'}
                className="animate-in duration-150 fade-in-0 motion-reduce:animate-none"
              >
                {models && models.length > 0
                  ? t('modelDownload.count', { count: visibleModels.length })
                  : t('modelDownload.description')}
              </span>
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground/80">{t('modelDownload.credit')}</p>
          </div>
          <Button
            variant="outline"
            size={phoneLayout ? 'default' : 'sm'}
            className={phoneLayout ? 'h-11' : undefined}
            aria-label={t('modelDownload.refresh')}
            disabled={active !== null}
            onClick={(): void => void spin((): Promise<void> => loadModels(true))}
          >
            <RefreshCw className={cn('size-4', spinning && 'spin-once')} />
          </Button>
        </div>

        <div
          className={cn('mt-4 flex items-center gap-3', phoneLayout && 'flex-col items-stretch')}
        >
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              placeholder={t('modelDownload.searchPlaceholder')}
              className={cn('h-9 pl-9', phoneLayout && 'h-11')}
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setQuery(event.currentTarget.value)
              }
            />
          </div>
          <div className="flex shrink-0 items-center gap-1" role="group">
            {GROUP_FILTERS.map(
              (filter: GroupFilter): JSX.Element => (
                <Button
                  key={filter}
                  type="button"
                  size="sm"
                  variant={group === filter ? 'default' : 'outline'}
                  className={cn(
                    'transition-colors motion-reduce:transition-none',
                    phoneLayout && 'h-11 flex-1'
                  )}
                  aria-pressed={group === filter}
                  onClick={(): void => setGroup(filter)}
                >
                  {groupLabel(filter)}
                </Button>
              )
            )}
          </div>
        </div>
      </div>

      <div
        className={cn(
          'flex-1 overflow-auto overscroll-none px-8 pb-6 scrollbar-thin scrollbar-thumb-muted-foreground/30 scrollbar-track-transparent',
          mobileRuntime && 'mobile-page-scrollbar',
          phoneLayout && 'px-4 pb-5'
        )}
      >
        {models === null ? (
          <div className="flex h-full flex-col items-center justify-center pb-16 text-center">
            <Box className="mb-4 size-12 text-muted-foreground/60" />
            <p className="mb-4 text-sm text-muted-foreground">{t('modelDownload.loadFailed')}</p>
            <Button size="sm" variant="outline" onClick={(): void => void loadModels(true)}>
              <RefreshCw className="mr-1 size-4" />
              {t('common.retry')}
            </Button>
          </div>
        ) : visibleModels.length === 0 ? (
          <div className="flex h-full animate-in flex-col items-center justify-center pb-16 text-center duration-150 fade-in-0 motion-reduce:animate-none">
            <Box className="mb-4 size-12 text-muted-foreground/60" />
            <p className="text-sm text-muted-foreground">{t('modelDownload.noResults')}</p>
          </div>
        ) : (
          <>
            <div className={cn(phoneLayout ? 'space-y-2' : 'divide-y divide-border')}>
              {visibleModels.slice(0, renderedRows).map((model: SekaiModelItem): JSX.Element => {
                const rowKey: string = rowKeyOf(model)
                const installed: boolean = installedNames.has(model.modelName)
                const downloading: ActiveDownload | null =
                  active?.kind === 'download' && active.rowKey === rowKey ? active : null
                const percent: number =
                  downloading && downloading.total > 0
                    ? Math.round((downloading.completed / downloading.total) * 100)
                    : 0

                return (
                  <div
                    key={rowKey}
                    className={cn(
                      'flex items-center gap-3 rounded-md py-3 [contain-intrinsic-size:auto_65px] [content-visibility:auto]',
                      phoneLayout && 'min-h-16 rounded-xl border bg-card px-3 py-2 shadow-xs'
                    )}
                  >
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      <Box className="size-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{model.modelName}</span>
                      <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                        {modelGroupLabel(model)} ·{' '}
                        <span className="font-mono">{model.modelBase}</span>
                      </span>
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className={phoneLayout ? 'size-10' : 'size-9'}
                        disabled={active !== null}
                        title={active ? t('modelDownload.busy') : t('modelDownload.preview')}
                        aria-label={t('modelDownload.previewAria', { name: model.modelName })}
                        onClick={(): void => void openPreview(model)}
                      >
                        <Eye className="size-4" />
                      </Button>
                      <div
                        className={cn(
                          'flex flex-col items-stretch justify-center gap-1.5',
                          phoneLayout
                            ? cn(
                                'transition-[width] duration-200 ease-out motion-reduce:transition-none',
                                downloading || installed ? 'w-24' : 'w-10'
                              )
                            : 'w-28'
                        )}
                      >
                        {downloading ? (
                          <>
                            <span className="text-center text-xs text-muted-foreground tabular-nums">
                              {downloading.total > 0
                                ? t('modelDownload.progress', {
                                    completed: downloading.completed,
                                    total: downloading.total
                                  })
                                : t('modelDownload.preparing')}
                            </span>
                            <span
                              className="h-1 overflow-hidden rounded-full bg-muted"
                              role="progressbar"
                              aria-valuemin={0}
                              aria-valuemax={100}
                              aria-valuenow={percent}
                            >
                              <span
                                className="block h-full w-full origin-left rounded-full bg-primary transition-transform duration-200 ease-out motion-reduce:transition-none"
                                style={{ transform: `scaleX(${percent / 100})` }}
                              />
                            </span>
                          </>
                        ) : installed ? (
                          <span className="flex items-center justify-center gap-1 text-xs text-muted-foreground">
                            <Check className="size-3.5" />
                            {t('modelDownload.installed')}
                          </span>
                        ) : (
                          <Button
                            size={phoneLayout ? 'icon' : 'sm'}
                            variant="outline"
                            className={phoneLayout ? 'size-10' : undefined}
                            disabled={active !== null}
                            title={active ? t('modelDownload.busy') : undefined}
                            aria-label={t('modelDownload.downloadAria', { name: model.modelName })}
                            onClick={(): void => void startDownload(model)}
                          >
                            <Download className={cn('size-4', !phoneLayout && 'mr-1')} />
                            {phoneLayout ? null : t('modelDownload.download')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
            {hasMoreRows ? <div ref={loadMoreRef} className="h-px" aria-hidden="true" /> : null}
          </>
        )}
      </div>

      {preview ? (
        <Suspense fallback={null}>
          <SekaiModelPreviewDialog
            open={preview.open}
            modelName={preview.model.modelName}
            description={`${modelGroupLabel(preview.model)} · ${preview.model.modelBase}`}
            state={
              preview.state.status === 'loading' && active?.kind === 'preview'
                ? { status: 'loading', completed: active.completed, total: active.total }
                : preview.state
            }
            installed={installedNames.has(preview.model.modelName)}
            downloadDisabled={active !== null}
            onDownload={(): void => {
              closePreview()
              void startDownload(preview.model)
            }}
            onClose={closePreview}
          />
        </Suspense>
      ) : null}

      {notice && (
        <Toast
          key={notice.id}
          message={notice.message}
          variant={notice.variant}
          closeLabel={t('common.close')}
          onDismiss={(): void => setNotice(null)}
        />
      )}
    </div>
  )
}

/** Stays blank for a moment, so a quick load does not flash, then shows that the page is loading. */
function LoadingIndicator(): JSX.Element {
  const { t } = useTranslation()
  const [visible, setVisible] = useState<boolean>(false)

  useEffect((): (() => void) => {
    const timer: number = window.setTimeout(
      (): void => setVisible(true),
      LOADING_INDICATOR_DELAY_MS
    )
    return (): void => window.clearTimeout(timer)
  }, [])

  return (
    <div className="flex h-full items-center justify-center">
      {visible ? (
        <div
          className="flex animate-in flex-col items-center gap-3 text-sm text-muted-foreground duration-150 fade-in-0 motion-reduce:animate-none"
          role="status"
        >
          <LoaderCircle className="size-6 animate-spin motion-reduce:animate-none" />
          <span>{t('modelDownload.loading')}</span>
        </div>
      ) : null}
    </div>
  )
}
