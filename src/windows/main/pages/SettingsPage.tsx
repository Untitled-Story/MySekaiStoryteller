import type { ChangeEvent, JSX, MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Input } from '@/components/ui/Input'
import { Switch } from '@/components/ui/Switch'
import { Button } from '@/components/ui/Button'
import { useSettings } from '@/settings/useSettings'
import type { SettingsHook } from '@/settings/useSettingsState'
import type {
  AppLanguage,
  ClickModifierBinding,
  PlaybackFontSettings,
  ShortcutBinding,
  ShortcutSettings
} from '@/settings/types'
import {
  DEFAULT_PLAYBACK_FONT_FAMILY,
  defaultPlaybackFont,
  type DataFontInfo
} from '@/settings/fonts'
import {
  clickModifierBindingsConflict,
  clickModifierBindingsEqual,
  clickModifierLabels,
  clickModifiersFromEvent,
  DEFAULT_SHORTCUTS,
  hasClickModifier,
  shortcutBindingFromEvent,
  shortcutBindingLabels,
  shortcutBindingsConflict,
  shortcutBindingsEqual,
  TOGGLE_SELECT_MODIFIER
} from '@/settings/shortcuts'
import { useUpdates } from '@/windows/main/hooks/useUpdates'
import { SettingRow } from '@/windows/main/components/SettingRow'
import { getDataFonts, getLogPath } from '@/workspace/api'
import { open } from '@/lib/dialog'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { FileArchive, FolderOpen, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { describeError, logger } from '@/lib/logger'
import { exportPreparedDiagnosticBundle, type DiagnosticExportResult } from '@/lib/diagnostics'
import { getRuntimePlatform, isMobileRuntime } from '@/lib/platform'
import { clearSekaiModelCache, getSekaiModelCacheSize } from '@/modelDownload/api'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/style'
import { invalidateFfmpegCapabilityCache, probeFfmpegCapabilities } from '@/export/exportApi'
import type { FfmpegCapabilities } from '@/export/types'

export default function SettingsPage(): JSX.Element {
  const { t } = useTranslation()
  const mobileRuntime: boolean = isMobileRuntime()
  const androidRuntime: boolean = getRuntimePlatform() === 'android'
  const settings: SettingsHook = useSettings()
  const {
    language,
    appearance,
    playback,
    shortcuts,
    interaction,
    exportSettings,
    updates,
    developerMode,
    workspaceDir,
    setLanguage,
    setFollowSystem,
    setManualTheme,
    setMemorySizeMb,
    setRenderPrecision,
    setIdleFloat,
    setTextLipSync,
    setPlaybackFont,
    setShortcuts,
    setFullscreenMode,
    setFfmpegPath,
    setUpdates,
    setDeveloperMode,
    setWorkspaceDir
  } = settings
  const { status: updateStatus, update, checkNow } = useUpdates()
  const [renderPrecisionText, setRenderPrecisionText] = useState<string>(() =>
    renderPrecisionToText(playback.renderPrecision)
  )
  const [ffmpegPathInput, setFfmpegPathInput] = useState<string>(
    (): string => exportSettings.ffmpegPath ?? ''
  )
  const [ffmpegCaps, setFfmpegCaps] = useState<FfmpegCapabilities | null>(null)
  const [checkingFfmpeg, setCheckingFfmpeg] = useState<boolean>(false)
  const ffmpegProbeSeqRef = useRef<number>(0)
  const [dataFonts, setDataFonts] = useState<DataFontInfo[]>([])
  const [logPath, setLogPath] = useState<string>(() => t('settings.logDefault'))
  const [shortcutConflict, setShortcutConflict] = useState<ShortcutConflict | null>(null)
  const [recordingRangeSelect, setRecordingRangeSelect] = useState<boolean>(false)
  const [heldModifiers, setHeldModifiers] = useState<ClickModifierBinding | null>(null)
  const [rangeSelectError, setRangeSelectError] = useState<string | null>(null)
  const [recordingShortcutId, setRecordingShortcutId] = useState<ShortcutCommandId | null>(null)
  const [diagnosticExportStatus, setDiagnosticExportStatus] =
    useState<DiagnosticExportStatus>('idle')

  useEffect(() => {
    setRenderPrecisionText(renderPrecisionToText(playback.renderPrecision))
  }, [playback.renderPrecision])

  useEffect((): void => {
    setFfmpegPathInput(exportSettings.ffmpegPath ?? '')
  }, [exportSettings.ffmpegPath])

  const checkFfmpegStatus: (customPath?: string, forceRefresh?: boolean) => Promise<void> =
    useCallback(
      async (customPath?: string, forceRefresh: boolean = false): Promise<void> => {
        if (mobileRuntime) return
        const probeSeq: number = ++ffmpegProbeSeqRef.current
        if (forceRefresh) {
          invalidateFfmpegCapabilityCache()
        }
        setCheckingFfmpeg(true)
        try {
          const caps: FfmpegCapabilities = await probeFfmpegCapabilities(customPath)
          if (ffmpegProbeSeqRef.current !== probeSeq) return
          setFfmpegCaps(caps)
        } catch {
          if (ffmpegProbeSeqRef.current !== probeSeq) return
          setFfmpegCaps({
            available: false,
            executablePath: null,
            version: null,
            customPathInvalid: Boolean(customPath),
            hardwareEncoders: [],
            softwareEncoders: []
          })
        } finally {
          if (ffmpegProbeSeqRef.current === probeSeq) {
            setCheckingFfmpeg(false)
          }
        }
      },
      [mobileRuntime]
    )

  useEffect((): (() => void) | undefined => {
    if (mobileRuntime) return undefined
    void checkFfmpegStatus(exportSettings.ffmpegPath)
    return (): void => {
      ffmpegProbeSeqRef.current += 1
    }
  }, [mobileRuntime, exportSettings.ffmpegPath, checkFfmpegStatus])

  useEffect(() => {
    let cancelled: boolean = false

    if (!workspaceDir) {
      setDataFonts([])
      return
    }

    getDataFonts()
      .then((fonts: DataFontInfo[]): void => {
        if (cancelled) return
        setDataFonts(fonts)
      })
      .catch((): void => {
        if (cancelled) return
        setDataFonts([])
      })

    return (): void => {
      cancelled = true
    }
  }, [workspaceDir])

  useEffect((): void => {
    void getLogPath()
      .then((path: string): void => setLogPath(path))
      .catch((error: unknown): void => {
        logger.warn('settings.log_path_failed', { error: describeError(error) })
      })
  }, [])

  const handleChangeWorkspace = async (): Promise<void> => {
    const selected: string | string[] | null = await open({
      title: t('workspace.choose'),
      directory: true,
      multiple: false
    })

    if (typeof selected === 'string') {
      setWorkspaceDir(selected)
    }
  }

  const handleFontChange = (event: ChangeEvent<HTMLSelectElement>): void => {
    setPlaybackFont(selectValueToPlaybackFont(event.target.value, dataFonts, playback.font))
  }

  const handleOpenLogDirectory = async (): Promise<void> => {
    try {
      const path: string = await getLogPath()
      await revealItemInDir(path)
      logger.info('settings.log_directory_opened')
    } catch (error: unknown) {
      logger.error('settings.log_directory_open_failed', { error: describeError(error) })
    }
  }

  const handleExportDiagnostics = async (): Promise<void> => {
    const startedAt: number = performance.now()
    setDiagnosticExportStatus('exporting')
    logger.info('settings.diagnostic_export_started')
    try {
      const result: DiagnosticExportResult = await exportPreparedDiagnosticBundle()
      setDiagnosticExportStatus(result === 'saved' ? 'saved' : 'idle')
      if (result === 'saved') {
        logger.info('settings.diagnostic_exported', {
          durationMs: Math.round(performance.now() - startedAt)
        })
      } else {
        logger.info('settings.diagnostic_export_cancelled', {
          durationMs: Math.round(performance.now() - startedAt)
        })
      }
    } catch (error: unknown) {
      logger.error('settings.diagnostic_export_failed', {
        durationMs: Math.round(performance.now() - startedAt),
        error: describeError(error)
      })
      setDiagnosticExportStatus('error')
    }
  }

  const fontValue: string = playbackFontToSelectValue(playback.font)
  const missingDataFont: Extract<PlaybackFontSettings, { source: 'data' }> | null =
    getMissingDataFont(playback.font, dataFonts)

  const handleShortcutChange = useCallback(
    (id: ShortcutCommandId, binding: ShortcutBinding): boolean => {
      const conflict: ShortcutCommandDefinition | undefined = SHORTCUT_COMMANDS.find(
        (command: ShortcutCommandDefinition): boolean =>
          command.scope === shortcutScope(id) &&
          command.id !== id &&
          shortcutBindingsConflict(getShortcutBinding(shortcuts, command.id), binding)
      )

      if (conflict) {
        setShortcutConflict({
          id,
          message: t('settings.conflict', { title: t(conflict.titleKey) })
        })
        return false
      }

      setShortcutConflict(null)
      setShortcuts(updateShortcutBinding(shortcuts, id, binding))
      return true
    },
    [setShortcuts, shortcuts, t]
  )

  function handleShortcutReset(id: ShortcutCommandId): void {
    setRecordingShortcutId(null)
    handleShortcutChange(id, getShortcutBinding(DEFAULT_SHORTCUTS, id))
  }

  function handleRecordingShortcutIdChange(id: ShortcutCommandId | null): void {
    setShortcutConflict(null)
    setRecordingRangeSelect(false)
    setRecordingShortcutId(id)
  }

  const handleRangeSelectChange = useCallback(
    (binding: ClickModifierBinding): boolean => {
      if (clickModifierBindingsConflict(binding, TOGGLE_SELECT_MODIFIER)) {
        setRangeSelectError(t('settings.conflict', { title: t('settings.toggleSelect') }))
        return false
      }

      setRangeSelectError(null)
      setShortcuts({ ...shortcuts, editor: { ...shortcuts.editor, rangeSelect: binding } })
      return true
    },
    [setShortcuts, shortcuts, t]
  )

  function handleRangeSelectRecordingChange(recording: boolean): void {
    setRangeSelectError(null)
    setHeldModifiers(null)
    setShortcutConflict(null)
    setRecordingShortcutId(null)
    setRecordingRangeSelect(recording)
  }

  function handleRangeSelectReset(): void {
    handleRangeSelectRecordingChange(false)
    handleRangeSelectChange(DEFAULT_SHORTCUTS.editor.rangeSelect)
  }

  useEffect((): (() => void) | undefined => {
    const activeShortcutId: ShortcutCommandId | null = recordingShortcutId
    if (!activeShortcutId) return undefined
    const capturedShortcutId: ShortcutCommandId = activeShortcutId

    function captureShortcut(event: KeyboardEvent): void {
      event.preventDefault()
      event.stopImmediatePropagation()

      const binding: ShortcutBinding | null = shortcutBindingFromEvent(event)
      if (!binding) return
      if (handleShortcutChange(capturedShortcutId, binding)) {
        setRecordingShortcutId(null)
      }
    }

    window.addEventListener('keydown', captureShortcut, true)
    return (): void => window.removeEventListener('keydown', captureShortcut, true)
  }, [handleShortcutChange, recordingShortcutId])

  // The range key is only modifier keys, so it is recorded by holding them and letting go: the
  // most keys held together are what is kept.
  useEffect((): (() => void) | undefined => {
    if (!recordingRangeSelect) return undefined

    let held: ClickModifierBinding | null = null
    const count = (binding: ClickModifierBinding): number => clickModifierLabels(binding).length

    function stop(): void {
      setHeldModifiers(null)
      setRecordingRangeSelect(false)
    }

    function captureKeyDown(event: KeyboardEvent): void {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (event.key === 'Escape') {
        stop()
        return
      }

      const current: ClickModifierBinding = clickModifiersFromEvent(event)
      if (hasClickModifier(current) && (held === null || count(current) >= count(held))) {
        held = current
        setHeldModifiers(current)
      }
    }

    function captureKeyUp(event: KeyboardEvent): void {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (hasClickModifier(clickModifiersFromEvent(event)) || held === null) return

      const chosen: ClickModifierBinding = held
      held = null
      setHeldModifiers(null)
      if (handleRangeSelectChange(chosen)) setRecordingRangeSelect(false)
    }

    window.addEventListener('keydown', captureKeyDown, true)
    window.addEventListener('keyup', captureKeyUp, true)
    window.addEventListener('blur', stop)
    return (): void => {
      window.removeEventListener('keydown', captureKeyDown, true)
      window.removeEventListener('keyup', captureKeyUp, true)
      window.removeEventListener('blur', stop)
    }
  }, [handleRangeSelectChange, recordingRangeSelect])

  return (
    <div
      className={cn(
        'flex h-full flex-col overflow-y-auto overscroll-none px-5 py-6 pb-8 select-none scrollbar-thin scrollbar-thumb-muted-foreground/30 scrollbar-track-transparent sm:px-8 sm:py-8',
        mobileRuntime && 'mobile-page-scrollbar'
      )}
    >
      <div className="mb-2 w-full max-w-2xl space-y-1">
        <h2 className="text-2xl font-semibold leading-tight">{t('settings.storage')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.storageDescription')}</p>
      </div>

      <div className="w-full max-w-2xl divide-y divide-border">
        {!androidRuntime ? (
          <>
            <SettingRow
              title={t('settings.workspace')}
              description={workspaceDir ?? t('common.missing')}
            >
              <Button variant="outline" size="sm" onClick={handleChangeWorkspace}>
                <FolderOpen className="mr-1.5 h-3.5 w-3.5" />
                {t('common.change')}
              </Button>
            </SettingRow>
            <SettingRow title={t('settings.logs')} description={logPath}>
              <Button variant="outline" size="sm" onClick={handleOpenLogDirectory}>
                <FolderOpen className="mr-1.5 h-3.5 w-3.5" />
                {t('common.open')}
              </Button>
            </SettingRow>
          </>
        ) : null}
        <ModelCacheRow />
      </div>

      <div className="mt-8 mb-2 w-full max-w-2xl space-y-1">
        <h2 className="text-2xl font-semibold leading-tight">{t('settings.diagnostics')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.diagnosticsDescription')}</p>
      </div>

      <div className="w-full max-w-2xl divide-y divide-border">
        <SettingRow
          title={t('settings.diagnosticReport')}
          description={t('settings.diagnosticReportDescription')}
        >
          <div className="flex flex-col items-end gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={diagnosticExportStatus === 'exporting'}
              onClick={(): void => void handleExportDiagnostics()}
            >
              <FileArchive className="mr-1.5 h-3.5 w-3.5" />
              {diagnosticExportStatus === 'exporting'
                ? t('settings.generatingDiagnosticReport')
                : t('settings.generateDiagnosticReport')}
            </Button>
            {diagnosticExportStatus === 'saved' || diagnosticExportStatus === 'error' ? (
              <p
                className={cn(
                  'max-w-72 text-right text-xs',
                  diagnosticExportStatus === 'error' ? 'text-destructive' : 'text-muted-foreground'
                )}
                aria-live="polite"
              >
                {diagnosticExportStatus === 'saved'
                  ? t('settings.diagnosticReportSaved')
                  : t('settings.diagnosticReportFailed')}
              </p>
            ) : null}
          </div>
        </SettingRow>
      </div>

      <div className="mt-8 mb-2 w-full max-w-2xl space-y-1">
        <h2 className="text-2xl font-semibold leading-tight">{t('updates.title')}</h2>
        <p className="text-sm text-muted-foreground">{t('updates.description')}</p>
      </div>

      <div className="w-full max-w-2xl divide-y divide-border">
        <SettingRow title={t('updates.auto')} description={t('updates.autoDescription')}>
          <Switch
            checked={updates.autoCheck}
            aria-label={t('updates.autoAria')}
            onCheckedChange={(checked: boolean): void =>
              setUpdates({ ...updates, autoCheck: checked })
            }
          />
        </SettingRow>
        <SettingRow
          title={t('updates.check')}
          description={t('updates.checkDescription', { version: __APP_VERSION__ })}
        >
          <div className="flex flex-col items-end gap-1.5">
            <Button
              variant="outline"
              size="sm"
              disabled={updateStatus === 'checking'}
              onClick={(): void => void checkNow()}
            >
              <RefreshCw
                className={cn('mr-1.5 h-3.5 w-3.5', updateStatus === 'checking' && 'animate-spin')}
              />
              {updateStatus === 'checking' ? t('updates.checking') : t('updates.checkButton')}
            </Button>
            {updateStatus === 'upToDate' ||
            updateStatus === 'error' ||
            (updateStatus === 'available' && update) ? (
              <p
                className={cn(
                  'max-w-72 text-right text-xs',
                  updateStatus === 'error' ? 'text-destructive' : 'text-muted-foreground'
                )}
                aria-live="polite"
              >
                {updateStatus === 'upToDate'
                  ? t('updates.upToDate')
                  : updateStatus === 'error'
                    ? t('updates.failed')
                    : t('updates.availableStatus', { version: update?.version })}
              </p>
            ) : null}
          </div>
        </SettingRow>
      </div>

      <div className="mt-8 mb-2 w-full max-w-2xl space-y-1">
        <h2 className="text-2xl font-semibold leading-tight">{t('settings.appearance')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.appearanceDescription')}</p>
      </div>

      <div className="w-full max-w-2xl divide-y divide-border">
        <SettingRow title={t('language.label')} description={t('language.description')}>
          <select
            value={language}
            onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
              setLanguage(event.target.value as AppLanguage)
            }
            className="border-input bg-background h-9 w-44 rounded-md border px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          >
            <option value="system">{t('language.system')}</option>
            <option value="zh-CN">{t('language.zhCN')}</option>
            <option value="zh-HK">{t('language.zhHK')}</option>
            <option value="en">{t('language.en')}</option>
            <option value="ja">{t('language.ja')}</option>
          </select>
        </SettingRow>
        <SettingRow title={t('settings.darkMode')} description={t('settings.darkModeDescription')}>
          <Switch
            checked={appearance.manualTheme === 'dark'}
            disabled={appearance.followSystem}
            aria-label={t('settings.darkModeAria')}
            onCheckedChange={(checked) => setManualTheme(checked ? 'dark' : 'light')}
          />
        </SettingRow>

        <SettingRow
          title={t('settings.followSystem')}
          description={t('settings.followSystemDescription')}
        >
          <Switch
            checked={appearance.followSystem}
            aria-label={t('settings.followSystemAria')}
            onCheckedChange={setFollowSystem}
          />
        </SettingRow>
      </div>

      <div className="w-full max-w-2xl space-y-1 mt-8 mb-2">
        <h2 className="text-2xl font-semibold leading-tight">{t('settings.playback')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.playbackDescription')}</p>
      </div>

      <div className="w-full max-w-2xl divide-y divide-border">
        <SettingRow title={t('settings.memory')} description={t('settings.memoryDescription')}>
          <Input
            type="number"
            min={64}
            step={16}
            value={playback.memorySizeMb.toString()}
            onChange={(event) => {
              const nextValue = Number(event.target.value)
              if (!Number.isNaN(nextValue)) {
                setMemorySizeMb(nextValue)
              }
            }}
            className="w-36"
          />
        </SettingRow>

        <SettingRow
          title={t('settings.precision')}
          description={t('settings.precisionDescription')}
        >
          <Input
            type="text"
            inputMode="decimal"
            placeholder={t('settings.precisionAuto')}
            value={renderPrecisionText}
            onChange={(event) => {
              const nextText = event.target.value.trim()
              setRenderPrecisionText(nextText)

              if (!nextText) {
                setRenderPrecision('Auto')
                return
              }

              const nextValue = Number(nextText)
              if (Number.isFinite(nextValue) && nextValue > 0) {
                setRenderPrecision(nextValue)
              }
            }}
            className="w-36"
          />
        </SettingRow>

        <SettingRow
          title={t('settings.idleFloat')}
          description={t('settings.idleFloatDescription')}
        >
          <Switch
            checked={playback.idleFloat}
            aria-label={t('settings.idleFloat')}
            onCheckedChange={setIdleFloat}
          />
        </SettingRow>

        <SettingRow
          title={t('settings.textLipSync')}
          description={t('settings.textLipSyncDescription')}
        >
          <Switch
            checked={playback.textLipSync}
            aria-label={t('settings.textLipSync')}
            onCheckedChange={setTextLipSync}
          />
        </SettingRow>

        <SettingRow title={t('settings.font')} description={t('settings.fontDescription')}>
          <select
            value={fontValue}
            onChange={handleFontChange}
            className="border-input bg-background h-9 w-56 rounded-md border px-3 py-1 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]"
          >
            <optgroup label={t('settings.defaultFont')}>
              <option value="default">
                {t('settings.defaultFont')} ({DEFAULT_PLAYBACK_FONT_FAMILY})
              </option>
            </optgroup>
            <optgroup label={t('settings.dataFonts')}>
              {missingDataFont ? (
                <option value={playbackFontToSelectValue(missingDataFont)}>
                  {t('settings.fontMissing', { family: missingDataFont.family })}
                </option>
              ) : null}
              {dataFonts.map(
                (font: DataFontInfo): JSX.Element => (
                  <option key={font.path} value={dataFontToSelectValue(font)}>
                    {font.family}
                  </option>
                )
              )}
            </optgroup>
          </select>
        </SettingRow>
      </div>

      {!mobileRuntime ? (
        <>
          <div className="w-full max-w-2xl space-y-1 mt-8 mb-2">
            <h2 className="text-2xl font-semibold leading-tight">
              {t('videoExport.settingsTitle')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('videoExport.settingsDescription')}</p>
          </div>

          <div className="w-full max-w-2xl space-y-4">
            <SettingRow
              title={t('videoExport.ffmpegPath')}
              description={t('videoExport.ffmpegPathDescription')}
            >
              <div className="flex flex-wrap items-center gap-2 justify-end">
                <Input
                  type="text"
                  aria-label={t('videoExport.ffmpegPath')}
                  className="h-9 w-56 text-sm"
                  placeholder={t('videoExport.ffmpegPathPlaceholder')}
                  value={ffmpegPathInput}
                  onChange={(e: ChangeEvent<HTMLInputElement>): void =>
                    setFfmpegPathInput(e.target.value)
                  }
                  onBlur={(): void => {
                    const trimmed: string = ffmpegPathInput.trim()
                    const normalized: string | undefined = trimmed.length > 0 ? trimmed : undefined
                    if (normalized !== exportSettings.ffmpegPath) {
                      setFfmpegPath(normalized)
                    }
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={(): void => {
                    void open({
                      directory: false,
                      multiple: false,
                      title: t('videoExport.ffmpegPath')
                    })
                      .then((selected: string | string[] | null): void => {
                        if (typeof selected === 'string' && selected.trim().length > 0) {
                          const nextPath: string = selected.trim()
                          setFfmpegPathInput(nextPath)
                          setFfmpegPath(nextPath)
                        }
                      })
                      .catch((): void => undefined)
                  }}
                >
                  {t('videoExport.browseFfmpeg')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!ffmpegPathInput && !exportSettings.ffmpegPath}
                  onClick={(): void => {
                    setFfmpegPathInput('')
                    if (exportSettings.ffmpegPath !== undefined) {
                      setFfmpegPath(undefined)
                    }
                  }}
                >
                  {t('videoExport.clearFfmpeg')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={checkingFfmpeg}
                  onClick={(): void => {
                    const trimmed: string = ffmpegPathInput.trim()
                    const targetPath: string | undefined = trimmed.length > 0 ? trimmed : undefined
                    if (targetPath !== exportSettings.ffmpegPath) {
                      invalidateFfmpegCapabilityCache()
                      setFfmpegPath(targetPath)
                    } else {
                      void checkFfmpegStatus(targetPath, true)
                    }
                  }}
                >
                  {checkingFfmpeg
                    ? t('videoExport.checkingFfmpeg')
                    : t('videoExport.recheckFfmpeg')}
                </Button>
              </div>
            </SettingRow>

            <div className="rounded-md border bg-muted/30 px-4 py-3 text-xs space-y-1">
              {checkingFfmpeg ? (
                <div className="text-muted-foreground">{t('videoExport.checkingFfmpeg')}</div>
              ) : ffmpegCaps?.customPathInvalid ? (
                <div className="text-destructive">{t('videoExport.ffmpegCustomInvalid')}</div>
              ) : ffmpegCaps?.available ? (
                <>
                  <div className="font-medium text-foreground">
                    {t('videoExport.ffmpegDetected', { version: ffmpegCaps.version ?? '' })}
                  </div>
                  {ffmpegCaps.executablePath && (
                    <div
                      className="truncate text-muted-foreground"
                      title={ffmpegCaps.executablePath}
                    >
                      {ffmpegCaps.executablePath}
                    </div>
                  )}
                  {ffmpegCaps.hardwareEncoders.length > 0 && (
                    <div className="text-muted-foreground">
                      {t('videoExport.ffmpegHwEncoders', {
                        encoders: ffmpegCaps.hardwareEncoders.join(', ')
                      })}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-muted-foreground">{t('videoExport.ffmpegMissing')}</div>
              )}
            </div>
          </div>
        </>
      ) : null}

      {androidRuntime ? (
        <>
          <div className="w-full max-w-2xl space-y-1 mt-8 mb-2">
            <h2 className="text-2xl font-semibold leading-tight">{t('settings.interaction')}</h2>
            <p className="text-sm text-muted-foreground">{t('settings.interactionDescription')}</p>
          </div>

          <div className="w-full max-w-2xl space-y-6">
            <SettingRow
              title={t('settings.fullscreenMode')}
              description={t('settings.fullscreenModeDescription')}
            >
              <Switch
                checked={interaction.fullscreenMode}
                aria-label={t('settings.fullscreenModeAria')}
                onCheckedChange={setFullscreenMode}
              />
            </SettingRow>
          </div>
        </>
      ) : null}

      {!mobileRuntime ? (
        <>
          <div className="w-full max-w-2xl space-y-1 mt-8 mb-2">
            <h2 className="text-2xl font-semibold leading-tight">{t('settings.shortcuts')}</h2>
            <p className="text-sm text-muted-foreground">{t('settings.shortcutsDescription')}</p>
          </div>

          <ShortcutGroup
            title={t('settings.editor')}
            commands={EDITOR_SHORTCUT_COMMANDS}
            shortcuts={shortcuts}
            conflict={shortcutConflict}
            recordingShortcutId={recordingShortcutId}
            onRecordingShortcutIdChange={handleRecordingShortcutIdChange}
            onReset={handleShortcutReset}
          >
            <SettingRow
              title={t('settings.rangeSelect')}
              description={t('settings.rangeSelectDescription')}
            >
              <ShortcutBindingEditor
                labels={[
                  ...clickModifierLabels(shortcuts.editor.rangeSelect),
                  t('settings.clickKey')
                ]}
                isDefault={clickModifierBindingsEqual(
                  shortcuts.editor.rangeSelect,
                  DEFAULT_SHORTCUTS.editor.rangeSelect
                )}
                error={rangeSelectError}
                recording={recordingRangeSelect}
                recordingLabels={
                  heldModifiers
                    ? [...clickModifierLabels(heldModifiers), t('settings.clickKey')]
                    : null
                }
                recordingHint={t('settings.recordingModifiers')}
                onRecordingChange={handleRangeSelectRecordingChange}
                onReset={handleRangeSelectReset}
              />
            </SettingRow>
            <SettingRow
              title={t('settings.toggleSelect')}
              description={t('settings.toggleSelectDescription')}
            >
              {/* Right padding of a reset button and its gap, so the keys line up with the rows above. */}
              <div className="flex h-8 items-center md:pr-9.5">
                <ShortcutKeys
                  labels={[...clickModifierLabels(TOGGLE_SELECT_MODIFIER), t('settings.clickKey')]}
                />
              </div>
            </SettingRow>
          </ShortcutGroup>
          <ShortcutGroup
            title={t('settings.player')}
            commands={PLAYER_SHORTCUT_COMMANDS}
            shortcuts={shortcuts}
            conflict={shortcutConflict}
            recordingShortcutId={recordingShortcutId}
            onRecordingShortcutIdChange={handleRecordingShortcutIdChange}
            onReset={handleShortcutReset}
          />
        </>
      ) : null}

      <div className="mt-8 mb-2 w-full max-w-2xl space-y-1">
        <h2 className="text-2xl leading-tight font-semibold">{t('settings.developer')}</h2>
        <p className="text-sm text-muted-foreground">{t('settings.developerDescription')}</p>
      </div>

      <div className="w-full max-w-2xl space-y-6">
        <SettingRow
          title={t('settings.developerMode')}
          description={t('settings.developerModeDescription')}
        >
          <Switch
            checked={developerMode}
            aria-label={t('settings.developerMode')}
            onCheckedChange={setDeveloperMode}
          />
        </SettingRow>
      </div>
    </div>
  )
}

type ShortcutCommandId =
  | 'editor.save'
  | 'editor.undo'
  | 'editor.redo'
  | 'player.reload'
  | 'player.enterFullscreen'
  | 'player.exitFullscreen'
  | 'player.close'

type ShortcutCommandDefinition = {
  id: ShortcutCommandId
  scope: 'editor' | 'player'
  titleKey: string
  descriptionKey: string
}

type ShortcutConflict = {
  id: ShortcutCommandId
  message: string
}

type DiagnosticExportStatus = 'idle' | 'exporting' | 'saved' | 'error'

const EDITOR_SHORTCUT_COMMANDS: readonly ShortcutCommandDefinition[] = [
  {
    id: 'editor.save',
    scope: 'editor',
    titleKey: 'settings.saveProject',
    descriptionKey: 'settings.saveProjectDescription'
  },
  {
    id: 'editor.undo',
    scope: 'editor',
    titleKey: 'settings.undoEdit',
    descriptionKey: 'settings.undoEditDescription'
  },
  {
    id: 'editor.redo',
    scope: 'editor',
    titleKey: 'settings.redoEdit',
    descriptionKey: 'settings.redoEditDescription'
  }
]

const PLAYER_SHORTCUT_COMMANDS: readonly ShortcutCommandDefinition[] = [
  {
    id: 'player.reload',
    scope: 'player',
    titleKey: 'settings.reloadPlayer',
    descriptionKey: 'settings.reloadPlayerDescription'
  },
  {
    id: 'player.enterFullscreen',
    scope: 'player',
    titleKey: 'settings.enterFullscreen',
    descriptionKey: 'settings.enterFullscreenDescription'
  },
  {
    id: 'player.exitFullscreen',
    scope: 'player',
    titleKey: 'settings.exitFullscreen',
    descriptionKey: 'settings.exitFullscreenDescription'
  },
  {
    id: 'player.close',
    scope: 'player',
    titleKey: 'settings.closePlayer',
    descriptionKey: 'settings.closePlayerDescription'
  }
]

const SHORTCUT_COMMANDS: readonly ShortcutCommandDefinition[] = [
  ...EDITOR_SHORTCUT_COMMANDS,
  ...PLAYER_SHORTCUT_COMMANDS
]

type ModelCacheStatus = 'idle' | 'clearing' | 'cleared' | 'error'

/** Size of the sekai.best model cache with a button to clear it. */
function ModelCacheRow(): JSX.Element {
  const { t } = useTranslation()
  const [bytes, setBytes] = useState<number | null>(null)
  const [status, setStatus] = useState<ModelCacheStatus>('idle')

  const refreshSize = useCallback((): void => {
    getSekaiModelCacheSize().then(setBytes, (error: unknown): void =>
      logger.error('settings.model_cache_size_failed', { error: describeError(error) })
    )
  }, [])

  useEffect((): void => {
    refreshSize()
  }, [refreshSize])

  async function clear(): Promise<void> {
    setStatus('clearing')
    try {
      await clearSekaiModelCache()
      setStatus('cleared')
    } catch (error: unknown) {
      logger.error('settings.model_cache_clear_failed', { error: describeError(error) })
      setStatus('error')
    } finally {
      refreshSize()
    }
  }

  return (
    <SettingRow
      title={t('settings.modelCache')}
      description={t('settings.modelCacheDescription', {
        size: bytes === null ? '…' : formatBytes(bytes)
      })}
    >
      <div className="flex flex-col items-end gap-1.5">
        <Button
          variant="outline"
          size="sm"
          disabled={status === 'clearing' || bytes === 0}
          onClick={(): void => void clear()}
        >
          <Trash2 className="mr-1.5 h-3.5 w-3.5" />
          {t('settings.clearModelCache')}
        </Button>
        <p
          className={cn(
            'min-h-4 max-w-72 text-right text-xs transition-opacity duration-150 motion-reduce:transition-none',
            status === 'error' ? 'text-destructive' : 'text-muted-foreground',
            status === 'cleared' || status === 'error' ? 'opacity-100' : 'opacity-0'
          )}
          aria-live="polite"
        >
          {status === 'cleared'
            ? t('settings.modelCacheCleared')
            : status === 'error'
              ? t('settings.modelCacheClearFailed')
              : null}
        </p>
      </div>
    </SettingRow>
  )
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(0, Math.round(bytes / 1024))} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function ShortcutGroup({
  title,
  commands,
  shortcuts,
  conflict,
  recordingShortcutId,
  onRecordingShortcutIdChange,
  onReset,
  children
}: {
  title: string
  commands: readonly ShortcutCommandDefinition[]
  shortcuts: ShortcutSettings
  conflict: ShortcutConflict | null
  recordingShortcutId: ShortcutCommandId | null
  onRecordingShortcutIdChange: (id: ShortcutCommandId | null) => void
  onReset: (id: ShortcutCommandId) => void
  /** Rows that follow the commands. */
  children?: ReactNode
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="mt-2 w-full max-w-2xl [&+&]:mt-5">
      <div className="border-b border-border pb-2 text-xs font-semibold tracking-[0.14em] text-muted-foreground uppercase">
        {title}
      </div>
      <div className="divide-y divide-border">
        {commands.map((command: ShortcutCommandDefinition): JSX.Element => {
          const binding: ShortcutBinding = getShortcutBinding(shortcuts, command.id)
          const defaultBinding: ShortcutBinding = getShortcutBinding(DEFAULT_SHORTCUTS, command.id)
          return (
            <SettingRow
              key={command.id}
              title={t(command.titleKey)}
              description={t(command.descriptionKey)}
            >
              <ShortcutBindingEditor
                labels={shortcutBindingLabels(binding)}
                isDefault={shortcutBindingsEqual(binding, defaultBinding)}
                error={conflict?.id === command.id ? conflict.message : null}
                recording={recordingShortcutId === command.id}
                onRecordingChange={(recording: boolean): void =>
                  onRecordingShortcutIdChange(recording ? command.id : null)
                }
                onReset={(): void => onReset(command.id)}
              />
            </SettingRow>
          )
        })}
        {children}
      </div>
    </div>
  )
}

function ShortcutBindingEditor({
  labels,
  isDefault,
  error,
  recording,
  recordingLabels = null,
  recordingHint,
  onRecordingChange,
  onReset
}: {
  /** The keys shown while the binding is not being recorded. */
  labels: readonly string[]
  isDefault: boolean
  error: string | null
  recording: boolean
  /** The keys held so far while recording, when there are any. */
  recordingLabels?: readonly string[] | null
  /** What to show while recording and nothing is held. Defaults to the shared recording text. */
  recordingHint?: string
  onRecordingChange: (recording: boolean) => void
  onReset: () => void
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          variant={recording ? 'secondary' : 'outline'}
          size="sm"
          className="min-w-30 justify-center px-2.5"
          aria-pressed={recording}
          onClick={(): void => onRecordingChange(!recording)}
        >
          {recording ? (
            recordingLabels ? (
              <ShortcutKeys labels={recordingLabels} />
            ) : (
              <span className="text-xs text-muted-foreground">
                {recordingHint ?? t('settings.recording')}
              </span>
            )
          ) : (
            <ShortcutKeys labels={labels} />
          )}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          disabled={isDefault}
          aria-label={t('settings.resetShortcut')}
          title={t('settings.resetShortcut')}
          onMouseDown={(event: ReactMouseEvent<HTMLButtonElement>): void => event.preventDefault()}
          onClick={onReset}
        >
          <RotateCcw className="size-3.5" />
        </Button>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  )
}

function ShortcutKeys({ labels }: { labels: readonly string[] }): JSX.Element {
  return (
    <span className="flex items-center gap-1" aria-label={labels.join(' + ')}>
      {labels.map(
        (key: string): JSX.Element => (
          <kbd
            key={key}
            aria-hidden="true"
            className="inline-flex h-5 min-w-5 items-center justify-center rounded border whitespace-nowrap border-border bg-muted/55 px-1 font-mono text-[10px] font-medium text-foreground shadow-[0_1px_0_0_var(--border)]"
          >
            {key}
          </kbd>
        )
      )}
    </span>
  )
}

function shortcutScope(id: ShortcutCommandId): 'editor' | 'player' {
  return id.startsWith('editor.') ? 'editor' : 'player'
}

function getShortcutBinding(settings: ShortcutSettings, id: ShortcutCommandId): ShortcutBinding {
  switch (id) {
    case 'editor.save':
      return settings.editor.save
    case 'editor.undo':
      return settings.editor.undo
    case 'editor.redo':
      return settings.editor.redo
    case 'player.reload':
      return settings.player.reload
    case 'player.enterFullscreen':
      return settings.player.enterFullscreen
    case 'player.exitFullscreen':
      return settings.player.exitFullscreen
    case 'player.close':
      return settings.player.close
  }
}

function updateShortcutBinding(
  settings: ShortcutSettings,
  id: ShortcutCommandId,
  binding: ShortcutBinding
): ShortcutSettings {
  switch (id) {
    case 'editor.save':
      return { ...settings, editor: { ...settings.editor, save: binding } }
    case 'editor.undo':
      return { ...settings, editor: { ...settings.editor, undo: binding } }
    case 'editor.redo':
      return { ...settings, editor: { ...settings.editor, redo: binding } }
    case 'player.reload':
      return { ...settings, player: { ...settings.player, reload: binding } }
    case 'player.enterFullscreen':
      return { ...settings, player: { ...settings.player, enterFullscreen: binding } }
    case 'player.exitFullscreen':
      return { ...settings, player: { ...settings.player, exitFullscreen: binding } }
    case 'player.close':
      return { ...settings, player: { ...settings.player, close: binding } }
  }
}

function renderPrecisionToText(value: number | 'Auto'): string {
  return value === 'Auto' ? '' : value.toString()
}

function getMissingDataFont(
  font: PlaybackFontSettings,
  dataFonts: readonly DataFontInfo[]
): Extract<PlaybackFontSettings, { source: 'data' }> | null {
  if (font.source !== 'data') return null

  const exists: boolean = dataFonts.some(
    (candidate: DataFontInfo): boolean => candidate.path === font.path
  )
  return exists ? null : font
}

function playbackFontToSelectValue(font: PlaybackFontSettings): string {
  if (font.source === 'data') return dataPathToSelectValue(font.path)
  return 'default'
}

function selectValueToPlaybackFont(
  value: string,
  dataFonts: readonly DataFontInfo[],
  currentFont: PlaybackFontSettings
): PlaybackFontSettings {
  if (value === 'default') return defaultPlaybackFont()

  if (value.startsWith('data:')) {
    const path: string = decodeURIComponent(value.slice('data:'.length))
    const font: DataFontInfo | undefined = dataFonts.find(
      (candidate: DataFontInfo): boolean => candidate.path === path
    )

    if (font) {
      return {
        source: 'data',
        family: font.family,
        path: font.path
      }
    }

    if (currentFont.source === 'data' && currentFont.path === path) return currentFont
    return defaultPlaybackFont()
  }

  return defaultPlaybackFont()
}

function dataFontToSelectValue(font: DataFontInfo): string {
  return dataPathToSelectValue(font.path)
}

function dataPathToSelectValue(path: string): string {
  return `data:${encodeURIComponent(path)}`
}
