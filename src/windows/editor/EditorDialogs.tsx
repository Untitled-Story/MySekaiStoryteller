import type { ChangeEvent, JSX } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, LoaderCircle } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@/components/ui/AlertDialog'
import { Button } from '@/components/ui/Button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import { Input } from '@/components/ui/Input'
import { ModelSourcePicker, type ModelSource } from '@/components/ModelSourcePicker'
import type { ModelRegistry } from '@/modelRegistry/schema'
import type { EditorAssetSelection } from './editorCatalog'
import type { ProjectAssetReference } from '@/project/assets'
import { cn } from '@/lib/style'
import { useTranslation } from 'react-i18next'

export type AssetDeletePrompt = {
  selection: EditorAssetSelection
  references: readonly ProjectAssetReference[]
}

export function EditorStateMessage({
  title,
  detail,
  loading = false,
  onRetry
}: {
  title: string
  detail: string
  loading?: boolean
  onRetry?: () => void
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <main className="flex h-screen items-center justify-center bg-background p-8 text-center">
      <div className="max-w-md">
        {loading && (
          <LoaderCircle className="mx-auto mb-4 size-5 animate-spin text-muted-foreground" />
        )}
        <h1 className="text-base font-semibold">{title}</h1>
        <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-muted-foreground">{detail}</p>
        {onRetry && (
          <Button type="button" variant="outline" size="sm" className="mt-5" onClick={onRetry}>
            {t('common.retry')}
          </Button>
        )}
      </div>
    </main>
  )
}

export function ProjectSwitchDialog({
  targetProjectName,
  saving,
  onAction
}: {
  targetProjectName: string | null
  saving: boolean
  onAction: (action: 'save' | 'discard' | 'cancel') => Promise<void>
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <AlertDialog open={targetProjectName !== null}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('editor.autosaveFailed')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('editor.projectSwitchSaveFailed', { name: targetProjectName ?? '' })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={saving}
            onClick={(): void => void onAction('cancel')}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={(): void => void onAction('discard')}
          >
            {t('editor.discardChanges')}
          </Button>
          <Button type="button" disabled={saving} onClick={(): void => void onAction('save')}>
            {t('editor.retryAndSwitch')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function AssetDeleteDialog({
  prompt,
  onCancel,
  onConfirm
}: {
  prompt: AssetDeletePrompt | null
  onCancel: () => void
  onConfirm: () => Promise<void>
}): JSX.Element {
  const { t } = useTranslation()
  const blocked: boolean = Boolean(prompt && prompt.references.length > 0)
  return (
    <AlertDialog
      open={prompt !== null}
      onOpenChange={(open: boolean): void => {
        if (!open) onCancel()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {blocked ? t('editor.referencedAssetTitle') : t('editor.deleteAssetTitle')}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {blocked
              ? t('editor.referencedAssetDescription', {
                  count: prompt?.references.length ?? 0,
                  key: prompt?.selection.key ?? ''
                })
              : t('editor.deleteAssetDescription', {
                  key: prompt?.selection.key ?? ''
                })}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {blocked && (
          <ul className="max-h-40 space-y-1 overflow-auto rounded-md border bg-muted/20 px-3 py-2 font-mono text-xs text-muted-foreground">
            {prompt?.references.map(
              (reference: ProjectAssetReference): JSX.Element => (
                <li key={`${reference.path}:${reference.snippetId ?? reference.snippetType}`}>
                  {reference.path} · {reference.snippetType}
                </li>
              )
            )}
          </ul>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel onClick={onCancel}>
            {blocked ? t('editor.acknowledged') : t('common.cancel')}
          </AlertDialogCancel>
          {!blocked && (
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={(): void => void onConfirm()}
            >
              {t('common.delete')}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function ModelRegistrationDialog({
  open,
  registry,
  onOpenChange,
  onRegister,
  onImport
}: {
  open: boolean
  registry: ModelRegistry
  onOpenChange: (open: boolean) => void
  onRegister: (modelId: string, key: string, name: string) => Promise<void>
  onImport: (
    sourcePath: string,
    archiveEntry: string | undefined,
    key: string,
    name: string
  ) => Promise<void>
}): JSX.Element {
  const { t } = useTranslation()
  const modelEntries = useMemo(
    (): [string, ModelRegistry['models'][string]][] =>
      Object.entries(registry.models).sort(([left], [right]): number => left.localeCompare(right)),
    [registry.models]
  )
  const firstModelId: string = modelEntries[0]?.[0] ?? ''
  const [mode, setMode] = useState<'existing' | 'import'>('existing')
  const [modelId, setModelId] = useState<string>('')
  const [source, setSource] = useState<ModelSource | null>(null)
  const [key, setKey] = useState<string>('')
  const [name, setName] = useState<string>('')
  const [submitting, setSubmitting] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  useEffect((): void => {
    if (!open) return
    setMode('existing')
    setModelId(firstModelId)
    setSource(null)
    setKey('')
    setName('')
    setSubmitting(false)
    setError('')
  }, [firstModelId, open])

  async function submit(): Promise<void> {
    if (submitting) return
    setSubmitting(true)
    setError('')
    try {
      if (mode === 'existing') {
        await onRegister(modelId, key, name)
      } else if (source) {
        await onImport(source.sourcePath, source.archiveEntry, key, name)
      }
    } catch (submitError: unknown) {
      setError(
        describeDialogError(
          submitError,
          mode === 'existing' ? t('editor.registerModelFailed') : t('editor.importModelFailed')
        )
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg min-w-0 overflow-hidden">
        <DialogHeader className="min-w-0">
          <DialogTitle>{t('editor.addModel')}</DialogTitle>
          <DialogDescription>{t('editor.addModelDescription')}</DialogDescription>
        </DialogHeader>

        <div className="grid min-w-0 grid-cols-2 rounded-md bg-muted p-1">
          <button
            type="button"
            className={cn(
              'h-8 rounded-sm text-xs transition-colors',
              mode === 'existing'
                ? 'bg-background font-medium shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            disabled={submitting}
            onClick={(): void => {
              setMode('existing')
              setError('')
            }}
          >
            {t('editor.existingModels')}
          </button>
          <button
            type="button"
            className={cn(
              'h-8 rounded-sm text-xs transition-colors',
              mode === 'import'
                ? 'bg-background font-medium shadow-xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
            disabled={submitting}
            onClick={(): void => {
              setMode('import')
              setError('')
            }}
          >
            {t('editor.importModel')}
          </button>
        </div>

        <div className="min-w-0 space-y-4">
          {mode === 'existing' ? (
            <label className="block min-w-0 text-xs font-medium text-muted-foreground">
              {t('editor.globalModel')}
              {modelEntries.length > 0 ? (
                <select
                  className="mt-2 h-9 w-full min-w-0 max-w-full rounded-md border bg-background px-2 text-sm text-foreground"
                  value={modelId}
                  disabled={submitting}
                  onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                    setModelId(event.currentTarget.value)
                  }
                >
                  {modelEntries.map(
                    ([id, entry]): JSX.Element => (
                      <option key={id} value={id}>
                        {entry.name ?? id} · {id}
                      </option>
                    )
                  )}
                </select>
              ) : (
                <span className="mt-2 block rounded-md border border-dashed px-3 py-4 text-sm font-normal">
                  {t('editor.noGlobalModels')}
                </span>
              )}
            </label>
          ) : (
            <ModelSourcePicker
              value={source}
              disabled={submitting}
              onChange={setSource}
              onError={setError}
            />
          )}

          <label className="block min-w-0 text-xs font-medium text-muted-foreground">
            {t('editor.optionalDisplayName')}
            <Input
              value={name}
              disabled={submitting}
              className="mt-2 h-9"
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setName(event.currentTarget.value)
              }
            />
          </label>
          <details className="group min-w-0 max-w-full overflow-hidden rounded-md border bg-muted/15">
            <summary className="flex h-9 cursor-pointer list-none items-center gap-2 px-3 text-xs font-medium text-muted-foreground select-none hover:text-foreground [&::-webkit-details-marker]:hidden">
              <ChevronRight className="size-3.5 transition-transform group-open:rotate-90" />
              {t('editor.advanced')}
            </summary>
            <div className="border-t px-3 py-3">
              <label className="block text-xs font-medium text-muted-foreground">
                {t('editor.projectAssetKey')}
                <Input
                  value={key}
                  disabled={submitting}
                  placeholder={t('editor.autoGeneratePlaceholder')}
                  className="mt-2 h-9 font-mono text-xs"
                  onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                    setKey(event.currentTarget.value)
                  }
                />
              </label>
            </div>
          </details>
          {error && <p className="min-w-0 break-all text-xs leading-5 text-destructive">{error}</p>}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={(): void => onOpenChange(false)}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            disabled={submitting || (mode === 'existing' ? !modelId : !source)}
            onClick={(): void => void submit()}
          >
            {submitting
              ? t('common.processing')
              : mode === 'existing'
                ? t('editor.addToProject')
                : t('editor.importAndAdd')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function describeDialogError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}
