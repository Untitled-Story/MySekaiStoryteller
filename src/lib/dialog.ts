import {
  open as openDialog,
  save as saveDialog,
  type DialogFilter,
  type OpenDialogOptions,
  type OpenDialogReturn,
  type SaveDialogOptions
} from '@tauri-apps/plugin-dialog'
import { logger, runLoggedOperation } from '@/lib/logger'

type DialogKind = 'open' | 'save'

/**
 * System file dialogs with the same signatures as `@tauri-apps/plugin-dialog`. Each call logs when the dialog
 * was requested, how long it took to hand back a result, and whether anything was picked, so a picker that
 * never returns shows up as a `started` entry with no `completed`. Titles and picked paths are not logged; a
 * failure entry carries the error message as the platform reports it.
 */
export function open<T extends OpenDialogOptions>(options?: T): Promise<OpenDialogReturn<T>> {
  return loggedDialog(
    'open',
    {
      directory: options?.directory === true,
      multiple: options?.multiple === true,
      extensions: filterExtensions(options?.filters)
    },
    (): Promise<OpenDialogReturn<T>> => openDialog(options)
  )
}

export function save(options?: SaveDialogOptions): Promise<string | null> {
  return loggedDialog(
    'save',
    { extensions: filterExtensions(options?.filters) },
    (): Promise<string | null> => saveDialog(options)
  )
}

async function loggedDialog<T>(
  kind: DialogKind,
  details: Readonly<Record<string, unknown>>,
  run: () => Promise<T>
): Promise<T> {
  const result: T = await runLoggedOperation(`dialog.${kind}`, details, run)
  const picked: boolean = Array.isArray(result) ? result.length > 0 : Boolean(result)
  logger.info(`dialog.${kind}.result`, { ...details, outcome: picked ? 'selected' : 'cancelled' })
  return result
}

function filterExtensions(filters: DialogFilter[] | undefined): string[] {
  return (filters ?? []).flatMap((filter: DialogFilter): string[] => filter.extensions)
}
