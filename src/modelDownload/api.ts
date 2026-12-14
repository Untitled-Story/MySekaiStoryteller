import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { z } from 'zod'
import { runLoggedOperation } from '@/lib/logger'
import { ImportedModelResultSchema, type ImportedModelResult } from '@/modelRegistry/schema'

const SEKAI_MODEL_PROGRESS_EVENT: string = 'sekai-model-download-progress'

export const SekaiModelItemSchema = z.object({
  modelName: z.string().min(1),
  modelBase: z.string(),
  modelPath: z.string().min(1),
  modelFile: z.string().min(1)
})

const DownloadProgressSchema = z.object({
  modelPath: z.string(),
  completed: z.number(),
  total: z.number()
})

const SekaiModelPreviewSchema = z.object({
  root: z.string().min(1),
  entry: z.string().min(1),
  motions: z.array(z.string()),
  facials: z.array(z.string())
})

export type SekaiModelPreview = z.infer<typeof SekaiModelPreviewSchema>
export type SekaiModelItem = z.infer<typeof SekaiModelItemSchema>
export type SekaiModelDownloadProgress = z.infer<typeof DownloadProgressSchema>

/** Reuses the cached list unless `refresh` is set. */
export async function listSekaiModels(refresh: boolean): Promise<SekaiModelItem[]> {
  const raw: unknown = await invoke<unknown>('list_sekai_models', { refresh })
  return z.array(SekaiModelItemSchema).parse(raw)
}

/** Downloads the model into the cache, without adding it to the library. */
export async function prepareSekaiModelPreview(model: SekaiModelItem): Promise<SekaiModelPreview> {
  const raw: unknown = await invoke<unknown>('prepare_sekai_model_preview', { model })
  return SekaiModelPreviewSchema.parse(raw)
}

export async function getSekaiModelCacheSize(): Promise<number> {
  return z.number().parse(await invoke<unknown>('get_sekai_model_cache_size'))
}

export async function clearSekaiModelCache(): Promise<void> {
  await invoke<unknown>('clear_sekai_model_cache')
}

export async function downloadSekaiModel(model: SekaiModelItem): Promise<ImportedModelResult> {
  return runLoggedOperation(
    'model.sekai_download',
    { modelName: model.modelName },
    async (): Promise<ImportedModelResult> => {
      const raw: unknown = await invoke<unknown>('download_sekai_model', { model })
      return ImportedModelResultSchema.parse(raw)
    }
  )
}

export function onSekaiModelDownloadProgress(
  handler: (progress: SekaiModelDownloadProgress) => void
): Promise<UnlistenFn> {
  return listen<unknown>(SEKAI_MODEL_PROGRESS_EVENT, (event): void => {
    const parsed = DownloadProgressSchema.safeParse(event.payload)
    if (parsed.success) handler(parsed.data)
  })
}
