import { useEffect, useMemo, useState } from 'react'
import { getSettings, saveSettings } from './api'
import { useSystemTheme } from './useSystemTheme'
import type {
  AgreementSettings,
  AppSettings,
  AppLanguage,
  AppearanceSettings,
  ExportSettings,
  InteractionSettings,
  PlaybackFontSettings,
  PlaybackSettings,
  RenderPrecision,
  ShortcutSettings,
  SystemTheme,
  UpdateSettings
} from './types'
import type { OnboardingSettings } from '@/onboarding/types'
import { AGREEMENT_VERSION } from '@/agreement/agreement'
import {
  DEFAULT_ONBOARDING,
  normalizeOnboardingSettings,
  onboardingSettingsEqual
} from '@/onboarding/types'
import { defaultPlaybackFont, normalizePlaybackFont } from './fonts'
import { defaultShortcutSettings, normalizeShortcutSettings } from './shortcuts'
import { describeError, logger } from '@/lib/logger'
import { listen, type Event as TauriEvent } from '@tauri-apps/api/event'
import { applyAppLanguage, normalizeAppLanguage } from '@/i18n'

export type SettingsHook = {
  loaded: boolean
  language: AppLanguage
  appearance: AppearanceSettings & { activeTheme: SystemTheme }
  playback: PlaybackSettings
  shortcuts: ShortcutSettings
  onboarding: OnboardingSettings
  /** Whether the agreement bundled with this build was accepted. */
  agreementAccepted: boolean
  interaction: InteractionSettings
  exportSettings: ExportSettings
  updates: UpdateSettings
  developerMode: boolean
  workspaceDir: string | null
  setLanguage: (language: AppLanguage) => void
  setFollowSystem: (follow: boolean) => void
  setManualTheme: (theme: SystemTheme) => void
  setMemorySizeMb: (value: number) => void
  setRenderPrecision: (value: RenderPrecision) => void
  setPlaybackFont: (value: PlaybackFontSettings) => void
  setIdleFloat: (value: boolean) => void
  setTextLipSync: (value: boolean) => void
  setShortcuts: (value: ShortcutSettings) => void
  setOnboarding: (value: OnboardingSettings) => void
  acceptAgreement: () => void
  setInteraction: (value: InteractionSettings) => void
  setFullscreenMode: (value: boolean) => void
  setFfmpegPath: (ffmpegPath?: string) => void
  setUpdates: (value: UpdateSettings) => void
  setDeveloperMode: (value: boolean) => void
  setWorkspaceDir: (dir: string) => void
}

const DEFAULT_PLAYBACK: PlaybackSettings = {
  memorySizeMb: 128,
  renderPrecision: 'Auto',
  font: defaultPlaybackFont(),
  idleFloat: false,
  textLipSync: true
}

const DEFAULT_INTERACTION: InteractionSettings = {
  fullscreenMode: false
}

const DEFAULT_EXPORT: ExportSettings = {
  ffmpegPath: undefined
}

const DEFAULT_UPDATES: UpdateSettings = {
  autoCheck: true,
  lastCheckedAt: 0
}

export function useSettingsState(): SettingsHook {
  const systemTheme = useSystemTheme()
  const [language, setLanguage] = useState<AppLanguage>('system')

  const [appearance, setAppearance] = useState<AppearanceSettings>(() => ({
    followSystem: true,
    manualTheme: systemTheme
  }))
  const [playback, setPlayback] = useState<PlaybackSettings>(() => ({
    memorySizeMb: DEFAULT_PLAYBACK.memorySizeMb,
    renderPrecision: DEFAULT_PLAYBACK.renderPrecision,
    font: DEFAULT_PLAYBACK.font,
    idleFloat: DEFAULT_PLAYBACK.idleFloat,
    textLipSync: DEFAULT_PLAYBACK.textLipSync
  }))
  const [workspaceDir, setWorkspaceDirState] = useState<string | null>(null)
  const [shortcuts, setShortcuts] = useState<ShortcutSettings>(defaultShortcutSettings)
  const [onboarding, setOnboarding] = useState<OnboardingSettings>(DEFAULT_ONBOARDING)
  const [agreement, setAgreement] = useState<AgreementSettings>({ acceptedAt: 0 })
  const [interactionState, setInteractionState] = useState<InteractionSettings>(DEFAULT_INTERACTION)
  const [exportSettings, setExportSettings] = useState<ExportSettings>(DEFAULT_EXPORT)
  const [updates, setUpdates] = useState<UpdateSettings>(DEFAULT_UPDATES)
  const [developerMode, setDeveloperMode] = useState<boolean>(false)
  const [loaded, setLoaded] = useState(false)
  const [persistenceReady, setPersistenceReady] = useState(false)

  const activeTheme = useMemo<SystemTheme>(
    () => (appearance.followSystem ? systemTheme : appearance.manualTheme),
    [appearance.followSystem, appearance.manualTheme, systemTheme]
  )

  // Load settings from backend on mount
  useEffect(() => {
    let cancelled = false
    const startedAt: number = performance.now()
    logger.info('settings.load_started')

    getSettings()
      .then((stored: AppSettings | null): void => {
        if (cancelled) return

        if (!stored) {
          logger.info('settings.load_completed', {
            durationMs: Math.round(performance.now() - startedAt),
            found: false
          })
          setPersistenceReady(true)
          setLoaded(true)
          return
        }
        setAppearance({
          followSystem: stored.appearance?.followSystem ?? true,
          manualTheme: stored.appearance?.manualTheme ?? systemTheme
        })
        setLanguage(normalizeAppLanguage(stored.language))
        setPlayback({
          memorySizeMb: stored.playback?.memorySizeMb ?? DEFAULT_PLAYBACK.memorySizeMb,
          renderPrecision: normalizeRenderPrecision(stored.playback?.renderPrecision),
          font: normalizePlaybackFont(stored.playback?.font),
          idleFloat: stored.playback?.idleFloat ?? DEFAULT_PLAYBACK.idleFloat,
          textLipSync: stored.playback?.textLipSync ?? DEFAULT_PLAYBACK.textLipSync
        })
        setShortcuts(normalizeShortcutSettings(stored.shortcuts))
        setOnboarding(normalizeOnboardingSettings(stored.onboarding))
        setAgreement({
          acceptedVersion: stored.agreement?.acceptedVersion,
          acceptedAt: stored.agreement?.acceptedAt ?? 0
        })
        setInteractionState({
          fullscreenMode: stored.interaction?.fullscreenMode ?? DEFAULT_INTERACTION.fullscreenMode
        })
        setExportSettings(normalizeExportSettings(stored.export))
        setUpdates({
          autoCheck: stored.updates?.autoCheck ?? DEFAULT_UPDATES.autoCheck,
          lastCheckedAt: stored.updates?.lastCheckedAt ?? DEFAULT_UPDATES.lastCheckedAt,
          skippedVersion: stored.updates?.skippedVersion
        })
        setDeveloperMode(Boolean(stored.developerMode))
        setWorkspaceDirState(stored.workspaceDir ?? null)
        setPersistenceReady(true)
        setLoaded(true)
        logger.info('settings.load_completed', {
          durationMs: Math.round(performance.now() - startedAt),
          found: true,
          hasWorkspace: Boolean(stored.workspaceDir)
        })
      })
      .catch((error: unknown): void => {
        if (cancelled) return
        logger.error('settings.load_failed', {
          durationMs: Math.round(performance.now() - startedAt),
          error: describeError(error)
        })
        setLoaded(true)
      })

    return () => {
      cancelled = true
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect((): (() => void) => {
    let disposed: boolean = false
    let unlisten: (() => void) | null = null

    void listen<AppSettings>('settings-changed', (event: TauriEvent<AppSettings>): void => {
      if (disposed) return
      const nextOnboarding: OnboardingSettings = normalizeOnboardingSettings(
        event.payload.onboarding
      )
      const nextExport: ExportSettings = normalizeExportSettings(event.payload.export)
      setLanguage(normalizeAppLanguage(event.payload.language))
      setExportSettings((current: ExportSettings): ExportSettings => {
        if (current.ffmpegPath === nextExport.ffmpegPath) {
          return current
        }
        return nextExport
      })
      setDeveloperMode(Boolean(event.payload.developerMode))
      setOnboarding((current: OnboardingSettings): OnboardingSettings => {
        return onboardingSettingsEqual(current, nextOnboarding) ? current : nextOnboarding
      })
    }).then((dispose: () => void): void => {
      if (disposed) dispose()
      else unlisten = dispose
    })

    return (): void => {
      disposed = true
      unlisten?.()
    }
  }, [])

  useEffect((): void => {
    applyAppLanguage(language)
  }, [language])

  // Save settings when they change
  useEffect(() => {
    if (!loaded || !persistenceReady) return

    const payload: AppSettings = {
      language,
      appearance: {
        followSystem: appearance.followSystem,
        manualTheme: appearance.manualTheme
      },
      playback,
      shortcuts,
      onboarding,
      agreement,
      interaction: interactionState,
      export: exportSettings,
      updates,
      developerMode,
      workspaceDir: workspaceDir ?? undefined
    }

    saveSettings(payload).catch((error: unknown): void => {
      logger.error('settings.save_failed', { error: describeError(error) })
    })
  }, [
    appearance.followSystem,
    appearance.manualTheme,
    playback,
    shortcuts,
    onboarding,
    agreement,
    interactionState,
    exportSettings,
    updates,
    developerMode,
    workspaceDir,
    loaded,
    persistenceReady,
    language
  ])

  return {
    loaded,
    language,
    appearance: { ...appearance, activeTheme },
    playback,
    shortcuts,
    onboarding,
    agreementAccepted: agreement.acceptedVersion === AGREEMENT_VERSION,
    interaction: interactionState,
    exportSettings,
    updates,
    developerMode,
    workspaceDir,
    setLanguage,
    setFollowSystem: (follow) =>
      setAppearance((prev) => ({
        ...prev,
        followSystem: follow
      })),
    setManualTheme: (theme) =>
      setAppearance((prev) => ({
        ...prev,
        manualTheme: theme
      })),
    setMemorySizeMb: (value) =>
      setPlayback((prev) => ({
        ...prev,
        memorySizeMb: value
      })),
    setRenderPrecision: (value) =>
      setPlayback((prev) => ({
        ...prev,
        renderPrecision: value
      })),
    setPlaybackFont: (value) =>
      setPlayback((prev) => ({
        ...prev,
        font: normalizePlaybackFont(value)
      })),
    setIdleFloat: (value) =>
      setPlayback((prev) => ({
        ...prev,
        idleFloat: value
      })),
    setTextLipSync: (value) =>
      setPlayback((prev) => ({
        ...prev,
        textLipSync: value
      })),
    setShortcuts: (value) => setShortcuts(normalizeShortcutSettings(value)),
    setOnboarding: (value) => setOnboarding(normalizeOnboardingSettings(value)),
    acceptAgreement: (): void =>
      setAgreement({ acceptedVersion: AGREEMENT_VERSION, acceptedAt: Date.now() }),
    setInteraction: (value) => setInteractionState(value),
    setFullscreenMode: (value) =>
      setInteractionState((prev) => ({
        ...prev,
        fullscreenMode: value
      })),
    setFfmpegPath: (ffmpegPath?: string): void =>
      setExportSettings(normalizeExportSettings({ ffmpegPath })),
    setUpdates,
    setDeveloperMode,
    setWorkspaceDir: (dir: string): void => {
      // Persist immediately so backend project commands never race with the
      // debounced settings effect (critical on first-run / clear-data mobile).
      setWorkspaceDirState(dir)
      setPersistenceReady(true)
      const payload: AppSettings = {
        language,
        appearance: {
          followSystem: appearance.followSystem,
          manualTheme: appearance.manualTheme
        },
        playback,
        shortcuts,
        onboarding,
        agreement,
        interaction: interactionState,
        export: exportSettings,
        updates,
        developerMode,
        workspaceDir: dir
      }
      void saveSettings(payload)
        .then((): void => {
          setLoaded(true)
        })
        .catch((error: unknown): void => {
          logger.error('settings.workspace_save_failed', { error: describeError(error) })
        })
    }
  }
}

function normalizeExportSettings(value: ExportSettings | undefined): ExportSettings {
  const trimmed: string | undefined = value?.ffmpegPath?.trim()
  return {
    ffmpegPath: trimmed && trimmed.length > 0 ? trimmed : undefined
  }
}

function normalizeRenderPrecision(value: RenderPrecision | undefined): RenderPrecision {
  if (value === 'Auto') return value
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  return DEFAULT_PLAYBACK.renderPrecision
}
