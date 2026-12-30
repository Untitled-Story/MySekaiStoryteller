import type { TFunction } from 'i18next'
import {
  RESOLUTION_PRESETS,
  VideoExportEngineUnavailableError,
  type ExportAudioCodec,
  type ExportVideoCodec,
  type ResolutionPreset,
  type ResolutionPresetId,
  type VideoContainerFormat,
  type VideoExportProgress
} from '@/export'
import { StoryBackgroundVideoLoadError, StorySnippetError } from '@/story'
import type { SnippetData, StoryData } from '@/story/schema'

export type ExportStatus =
  | 'idle'
  | 'exporting'
  | 'cancelling'
  | 'completed'
  | 'cancelled'
  | 'failed'

export const CONTAINER_OPTIONS: readonly VideoContainerFormat[] = ['mp4', 'webm', 'mov']

export function hasStoryAudio(story: StoryData): boolean {
  const walk = (snippets: readonly SnippetData[]): boolean => {
    for (const snippet of snippets) {
      if (snippet.type === 'Parallel') {
        if (walk(snippet.snippets)) return true
      } else if (snippet.type === 'Talk' && Boolean(snippet.data.voice)) {
        return true
      }
    }
    return false
  }
  return walk(story.snippets)
}

export function getPresetLabel(presetId: ResolutionPresetId, t: TFunction): string {
  switch (presetId) {
    case '720p':
      return t('videoExport.preset720p')
    case '1080p':
      return t('videoExport.preset1080p')
    case '2k':
      return t('videoExport.preset2k')
    case '4k':
      return t('videoExport.preset4k')
    case 'custom':
      return t('videoExport.presetCustom')
  }
}

export function getVideoCodecLabel(codec: ExportVideoCodec, t: TFunction): string {
  switch (codec) {
    case 'h264':
      return t('videoExport.codecH264')
    case 'hevc':
      return t('videoExport.codecHevc')
    case 'vp9':
      return t('videoExport.codecVp9')
    case 'av1':
      return t('videoExport.codecAv1')
    case 'prores':
      return t('videoExport.codecProres')
  }
}

export function getAudioCodecLabel(codec: ExportAudioCodec, t: TFunction): string {
  switch (codec) {
    case 'aac':
      return t('videoExport.audioAac')
    case 'opus':
      return t('videoExport.audioOpus')
    case 'pcm_s16le':
      return t('videoExport.audioPcm')
  }
}

export function getContainerLabel(format: VideoContainerFormat): string {
  return format.toUpperCase()
}

export const CONTAINER_MIME_TYPES: Readonly<Record<VideoContainerFormat, string>> = {
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime'
}

export function getContainerFileFilter(
  format: VideoContainerFormat,
  t: TFunction
): { name: string; extensions: string[] } {
  switch (format) {
    case 'mp4':
      return { name: t('videoExport.fileTypeMp4'), extensions: ['mp4'] }
    case 'webm':
      return { name: t('videoExport.fileTypeWebm'), extensions: ['webm'] }
    case 'mov':
      return { name: t('videoExport.fileTypeMov'), extensions: ['mov'] }
  }
}

export function formatDurationMs(ms: number): string {
  const totalSeconds: number = Math.max(0, Math.round(ms / 1000))
  const hours: number = Math.floor(totalSeconds / 3600)
  const minutes: number = Math.floor((totalSeconds % 3600) / 60)
  const seconds: number = totalSeconds % 60
  const paddedMin: string = String(minutes).padStart(2, '0')
  const paddedSec: string = String(seconds).padStart(2, '0')
  if (hours > 0) {
    return `${hours}:${paddedMin}:${paddedSec}`
  }
  return `${paddedMin}:${paddedSec}`
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units: readonly string[] = ['B', 'KB', 'MB', 'GB']
  let value: number = bytes
  let unitIndex: number = 0
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024
    unitIndex += 1
  }
  const precision: number = unitIndex === 0 ? 0 : value >= 100 ? 1 : 2
  return `${value.toFixed(precision)} ${units[unitIndex]}`
}

export function getPhaseText(progress: VideoExportProgress | null, t: TFunction): string {
  if (!progress) return t('videoExport.phasePreparing')
  switch (progress.phase) {
    case 'preparing':
      return t('videoExport.phasePreparing')
    case 'rendering':
      return t('videoExport.phaseRendering')
    case 'encodingAudio':
      return t('videoExport.phaseEncodingAudio')
    case 'muxing':
      return t('videoExport.phaseMuxing')
    case 'saving':
      return t('videoExport.phaseSaving')
    case 'completed':
      return t('videoExport.phaseCompleted')
    case 'cancelled':
      return t('videoExport.phaseCancelled')
    case 'failed':
      return t('videoExport.phaseFailed')
  }
}

export function formatExportError(
  error: unknown,
  t: TFunction,
  mobileRuntime: boolean = false
): string {
  if (error instanceof VideoExportEngineUnavailableError) {
    switch (error.code) {
      case 'WEBCODECS_AND_FFMPEG_UNAVAILABLE':
        return mobileRuntime
          ? t('videoExport.engineUnavailableMobile')
          : t('videoExport.engineUnavailableBoth')
      case 'FFMPEG_UNAVAILABLE':
        return t('videoExport.engineUnavailableFfmpeg')
      case 'WEBCODECS_UNAVAILABLE':
        return t('videoExport.engineUnavailableWebCodecs')
    }
  }
  if (
    error instanceof StoryBackgroundVideoLoadError ||
    (error instanceof StorySnippetError && error.cause instanceof StoryBackgroundVideoLoadError)
  ) {
    return t('videoExport.exportFailed', {
      error: t('editor.failedToLoadVideo')
    })
  }
  return t('videoExport.exportFailed', {
    error: error instanceof Error ? error.message : String(error)
  })
}

export function findMatchingResolutionPreset(width: number, height: number): ResolutionPresetId {
  const matched: ResolutionPreset | undefined = RESOLUTION_PRESETS.find(
    (preset: ResolutionPreset): boolean => preset.width === width && preset.height === height
  )
  return matched ? matched.id : 'custom'
}
