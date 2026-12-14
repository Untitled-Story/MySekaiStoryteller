import type { JSX } from 'react'
import { LoaderCircle } from 'lucide-react'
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
import { useViewportMode, type ViewportMode } from '@/hooks/useViewportMode'
import { localAssetUrl } from '@/lib/projectAssetUrl'
import { cn } from '@/lib/style'
import type { SekaiModelPreview } from '@/modelDownload/api'
import { useSettings } from '@/settings/useSettings'
import { ModelPreviewView } from '@/windows/editor/AssetPreviewPane'
import { resolveRenderPrecision } from '@/windows/editor/resolveRenderPrecision'
import { useModelPreview, type ModelPreviewSession } from '@/windows/editor/useModelPreviewSession'

export type SekaiPreviewState =
  | { status: 'loading'; completed: number; total: number }
  | { status: 'ready'; preview: SekaiModelPreview }
  | { status: 'error'; message: string }

/** Previews a sekai.best model from the download cache before it is added to the library. */
export default function SekaiModelPreviewDialog({
  open,
  modelName,
  description,
  state,
  installed,
  downloadDisabled,
  onDownload,
  onClose
}: {
  /** Controlled so the dialog can fade out; the heavy preview only lives while it is open. */
  open: boolean
  modelName: string
  description: string
  state: SekaiPreviewState
  installed: boolean
  downloadDisabled: boolean
  onDownload: () => void
  onClose: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const viewportMode: ViewportMode = useViewportMode()
  const compact: boolean = viewportMode === 'phone'

  return (
    <Dialog
      open={open}
      onOpenChange={(next: boolean): void => {
        if (!next) onClose()
      }}
    >
      <DialogContent className="max-w-3xl min-w-0 select-none">
        <DialogHeader className="min-w-0 pr-6 text-left">
          <DialogTitle className="truncate">{modelName}</DialogTitle>
          <DialogDescription className="truncate">{description}</DialogDescription>
        </DialogHeader>
        <div
          className={cn(
            'flex min-w-0 flex-col overflow-hidden rounded-lg border bg-background',
            compact ? 'h-[min(62dvh,36rem)]' : 'h-[min(65vh,32rem)]'
          )}
        >
          <div
            key={state.status === 'ready' ? 'ready' : 'message'}
            className="flex min-h-0 flex-1 animate-in flex-col duration-150 fade-in-0 motion-reduce:animate-none"
          >
            {state.status === 'ready' ? (
              <PreviewBody preview={state.preview} modelName={modelName} compact={compact} />
            ) : (
              <PreviewMessage state={state} />
            )}
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t('modelDownload.closePreview')}
          </Button>
          <Button type="button" disabled={installed || downloadDisabled} onClick={onDownload}>
            {installed ? t('modelDownload.installed') : t('modelDownload.download')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function PreviewBody({
  preview,
  modelName,
  compact
}: {
  preview: SekaiModelPreview
  modelName: string
  compact: boolean
}): JSX.Element {
  const { playback } = useSettings()
  const session: ModelPreviewSession = useModelPreview({
    modelUrl: localAssetUrl(preview.root, preview.entry),
    framing: { kind: 'fit' },
    staticPortrait: false,
    motions: preview.motions,
    facials: preview.facials,
    renderPrecision: resolveRenderPrecision(playback.renderPrecision),
    logContext: { modelName }
  })

  return <ModelPreviewView session={session} compact={compact} fill />
}

function PreviewMessage({
  state
}: {
  state: Exclude<SekaiPreviewState, { status: 'ready' }>
}): JSX.Element {
  const { t } = useTranslation()
  const loading: boolean = state.status === 'loading'

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-xs text-muted-foreground">
      {loading ? <LoaderCircle className="size-5 animate-spin motion-reduce:animate-none" /> : null}
      <span className="break-all">
        {state.status === 'error'
          ? state.message
          : state.total > 0
            ? t('modelDownload.previewing', { completed: state.completed, total: state.total })
            : t('modelDownload.previewPreparing')}
      </span>
    </div>
  )
}
