import type { JSX } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle, XCircle } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { VideoExportProgress, VideoExportResult } from '@/export'
import { isGalleryVideoUri } from '@/lib/videoGallery'
import { formatDurationMs, formatFileSize, getPhaseText, type ExportStatus } from './helpers'

export type VideoExportProgressPanelProps = {
  status: ExportStatus
  isExporting: boolean
  mobileRuntime: boolean
  progress: VideoExportProgress | null
  progressPercent: number
  result: VideoExportResult | null
  resultEngineLabel: string
  errorMessage: string | null
}

export function VideoExportProgressPanel({
  status,
  isExporting,
  mobileRuntime,
  progress,
  progressPercent,
  result,
  resultEngineLabel,
  errorMessage
}: VideoExportProgressPanelProps): JSX.Element {
  const { t } = useTranslation()

  return (
    <>
      {isExporting && (
        <div className="space-y-2 rounded-md border bg-muted/30 p-3">
          <div className="flex items-center justify-between text-sm font-medium">
            <span className="flex items-center gap-2">
              {isExporting && (
                <LoaderCircle
                  className={
                    mobileRuntime
                      ? 'size-4 shrink-0'
                      : 'size-4 animate-spin motion-reduce:animate-none shrink-0'
                  }
                />
              )}
              <span>
                {status === 'cancelling' ? t('videoExport.cancelling') : getPhaseText(progress, t)}
              </span>
            </span>
            <span className="tabular-nums text-xs text-muted-foreground">{progressPercent}%</span>
          </div>

          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full bg-primary" style={{ width: `${progressPercent}%` }} />
          </div>

          {progress && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
              <span>
                {t('videoExport.frameCounter', {
                  rendered: progress.renderedFrames,
                  total: progress.estimatedTotalFrames
                })}
              </span>
              <div className="flex flex-wrap items-center gap-3">
                {progress.fpsSpeed > 0 && (
                  <span>{t('videoExport.renderSpeed', { fps: progress.fpsSpeed.toFixed(1) })}</span>
                )}
                <span>
                  {t('videoExport.elapsedTime', {
                    elapsed: formatDurationMs(progress.elapsedMs)
                  })}
                </span>
                {progress.etaMs !== null && (
                  <span>
                    {t('videoExport.etaRemaining', {
                      eta: formatDurationMs(progress.etaMs)
                    })}
                  </span>
                )}
              </div>
            </div>
          )}

          {mobileRuntime && isExporting && (
            <div className="text-xs text-muted-foreground">
              {t('videoExport.mobileKeepForeground')}
            </div>
          )}
        </div>
      )}

      {status === 'completed' && result && (
        <div className="min-w-0 space-y-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-800 dark:text-emerald-200">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="size-4 shrink-0" />
            <span>{t('videoExport.phaseCompleted')}</span>
          </div>
          <div className="text-xs opacity-90">
            {t('videoExport.resultSummary', {
              duration: formatDurationMs(result.durationMs),
              frames: result.totalFrames,
              size: formatFileSize(result.fileSizeBytes),
              engine: resultEngineLabel
            })}
          </div>
          <div className="line-clamp-3 break-all text-xs opacity-75" title={result.outputPath}>
            {isGalleryVideoUri(result.outputPath)
              ? t('videoExport.savedToGallery')
              : result.outputPath}
          </div>
        </div>
      )}

      {status === 'cancelled' && (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
          <AlertCircle className="size-4 shrink-0" />
          <span>{t('videoExport.phaseCancelled')}</span>
        </div>
      )}

      {status === 'failed' && errorMessage && (
        <div className="flex min-w-0 items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-sm text-destructive">
          <XCircle className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{errorMessage}</span>
        </div>
      )}
    </>
  )
}
