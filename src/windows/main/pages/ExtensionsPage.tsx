import type { JSX } from 'react'
import { useRef, useState } from 'react'
import { open as openFileDialog } from '@tauri-apps/plugin-dialog'
import {
  ArrowUpRight,
  FolderOpen,
  PackagePlus,
  Puzzle,
  RefreshCw,
  Settings,
  ShieldAlert,
  Trash2
} from 'lucide-react'
import { useNavigate } from 'react-router'
import { useTranslation } from 'react-i18next'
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
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/ContextMenu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/Dialog'
import { Input } from '@/components/ui/Input'
import { Switch } from '@/components/ui/Switch'
import { Toast } from '@/components/ui/Toast'
import {
  getExtensionStorage,
  inspectExtensionDirectory,
  inspectExtensionPackage,
  installDevExtension,
  installExtensionPackage,
  patchExtensionStorage,
  reloadExtensions,
  setExtensionEnabled,
  uninstallExtension,
  useExtensionHost,
  useExtensionSnapshot,
  type ExtensionRuntimeRecord,
  type ExtensionSettingField,
  type ExtensionSettingsDefinition,
  type InspectedExtensionPackage,
  type RegisteredPage
} from '@/extensions'
import { useViewportMode, type ViewportMode } from '@/hooks/useViewportMode'
import { errorMessage } from '@/lib/errorMessage'
import { isMobileRuntime } from '@/lib/platform'
import { cn } from '@/lib/style'
import { useSettings } from '@/settings/useSettings'
import { useSpinOnce } from '@/windows/main/hooks/useSpinOnce'

const ROW_LEAVE_MS: number = 200
const SETTINGS_STORAGE_PREFIX = '__ext_setting__:'

type Notice = {
  readonly id: number
  readonly message: string
  readonly variant: 'success' | 'error'
}

type SettingsTarget = {
  readonly extensionId: string
  readonly name: string
  readonly schema: ExtensionSettingsDefinition
}

export default function ExtensionsPage(): JSX.Element {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const host = useExtensionHost()
  const snapshot = useExtensionSnapshot()
  const { developerMode } = useSettings()
  const viewportMode: ViewportMode = useViewportMode()
  const phoneLayout: boolean = viewportMode === 'phone'
  const mobileRuntime: boolean = isMobileRuntime()
  const showDevActions: boolean = developerMode && !mobileRuntime
  const { spinning, spin } = useSpinOnce()

  const [busyId, setBusyId] = useState<string | null>(null)
  const [leavingIds, setLeavingIds] = useState<ReadonlySet<string>>(() => new Set())
  const [installing, setInstalling] = useState<boolean>(false)
  const [pendingInstall, setPendingInstall] = useState<InspectedExtensionPackage | null>(null)
  const [pendingUninstall, setPendingUninstall] = useState<ExtensionRuntimeRecord | null>(null)
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null)
  const [settingsValues, setSettingsValues] = useState<Record<string, string | number | boolean>>(
    {}
  )
  const [savingSettings, setSavingSettings] = useState<boolean>(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const noticeIdRef = useRef<number>(0)

  function showNotice(message: string, variant: 'success' | 'error'): void {
    noticeIdRef.current += 1
    setNotice({ id: noticeIdRef.current, message, variant })
  }

  async function handlePickPackage(): Promise<void> {
    try {
      const selected = await openFileDialog({
        multiple: false,
        directory: false,
        filters: [{ name: t('extensions.openFileFilter'), extensions: ['mssx'] }]
      })
      if (typeof selected !== 'string' || !selected) return
      const inspected: InspectedExtensionPackage = await inspectExtensionPackage(selected)
      setPendingInstall(inspected)
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to inspect extension package'), 'error')
    }
  }

  async function handlePickDevFolder(): Promise<void> {
    try {
      const selected = await openFileDialog({
        multiple: false,
        directory: true
      })
      if (typeof selected !== 'string' || !selected) return
      const inspected: InspectedExtensionPackage = await inspectExtensionDirectory(selected)
      setPendingInstall(inspected)
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to inspect extension directory'), 'error')
    }
  }

  async function handleConfirmInstall(): Promise<void> {
    if (!pendingInstall || installing) return
    const target: InspectedExtensionPackage = pendingInstall
    setInstalling(true)
    try {
      const installed = target.isDev
        ? await installDevExtension(target.source)
        : await installExtensionPackage(target.source, target.sha256 || undefined)
      await host.sync()
      setPendingInstall(null)
      showNotice(
        t('extensions.installSuccess', { name: installed.manifest.name ?? installed.manifest.id }),
        'success'
      )
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to install extension'), 'error')
    } finally {
      setInstalling(false)
    }
  }

  async function handleToggle(record: ExtensionRuntimeRecord, enabled: boolean): Promise<void> {
    const id: string = record.installed.manifest.id
    setBusyId(id)
    try {
      await setExtensionEnabled(id, enabled)
      await host.sync()
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to toggle extension'), 'error')
    } finally {
      setBusyId(null)
    }
  }

  async function handleConfirmUninstall(): Promise<void> {
    if (!pendingUninstall) return
    const target: ExtensionRuntimeRecord = pendingUninstall
    const id: string = target.installed.manifest.id
    setBusyId(id)
    setPendingUninstall(null)
    setLeavingIds((prev: ReadonlySet<string>): ReadonlySet<string> => new Set([...prev, id]))
    try {
      await new Promise<void>((resolve: () => void): void => {
        window.setTimeout(resolve, ROW_LEAVE_MS)
      })
      await uninstallExtension(id)
      await host.sync()
      showNotice(
        t('extensions.uninstallSuccess', {
          name: target.installed.manifest.name ?? target.installed.manifest.id
        }),
        'success'
      )
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to uninstall extension'), 'error')
    } finally {
      setLeavingIds((prev: ReadonlySet<string>): ReadonlySet<string> => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      setBusyId(null)
    }
  }

  async function handleReload(): Promise<void> {
    await spin(async (): Promise<void> => {
      try {
        await reloadExtensions()
        await host.sync()
        showNotice(t('extensions.reloadSuccess'), 'success')
      } catch (error: unknown) {
        showNotice(errorMessage(error, 'Failed to reload extensions'), 'error')
      }
    })
  }

  async function handleOpenSettings(
    record: ExtensionRuntimeRecord,
    schema: ExtensionSettingsDefinition
  ): Promise<void> {
    const extensionId: string = record.installed.manifest.id
    const name: string = record.installed.manifest.name ?? extensionId
    try {
      const stored = await getExtensionStorage(extensionId)
      const initial: Record<string, string | number | boolean> = {}
      for (const field of schema.fields) {
        const raw = stored[`${SETTINGS_STORAGE_PREFIX}${field.key}`]
        if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') {
          initial[field.key] = raw
        } else {
          initial[field.key] = field.defaultValue
        }
      }
      setSettingsValues(initial)
      setSettingsTarget({ extensionId, name, schema })
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to load extension settings'), 'error')
    }
  }

  async function handleSaveSettings(): Promise<void> {
    if (!settingsTarget || savingSettings) return
    setSavingSettings(true)
    try {
      const updates: Record<string, unknown> = {}
      for (const field of settingsTarget.schema.fields) {
        updates[`${SETTINGS_STORAGE_PREFIX}${field.key}`] =
          settingsValues[field.key] ?? field.defaultValue
      }
      await patchExtensionStorage(settingsTarget.extensionId, updates)
      setSettingsTarget(null)
      showNotice(t('extensions.settingsSaved'), 'success')
    } catch (error: unknown) {
      showNotice(errorMessage(error, 'Failed to save extension settings'), 'error')
    } finally {
      setSavingSettings(false)
    }
  }

  const count: number = snapshot.extensions.length

  return (
    <div className="flex h-full select-none flex-col">
      <div className={cn('shrink-0 px-8 pt-8 pb-6', phoneLayout && 'px-4 pt-5 pb-4')}>
        <div
          className={cn(
            'flex items-center justify-between gap-3',
            phoneLayout && 'flex-col items-stretch gap-4'
          )}
        >
          <div className="min-w-0">
            <h2 className="text-2xl font-semibold">{t('extensions.pageTitle')}</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              {count > 0 ? t('extensions.count', { count }) : t('extensions.pageSubtitle')}
            </p>
          </div>
          <div
            className={cn('flex items-center gap-2', phoneLayout && 'grid grid-cols-[auto_1fr]')}
          >
            <Button
              type="button"
              variant="outline"
              size={phoneLayout ? 'icon' : 'sm'}
              className={phoneLayout ? 'size-11' : undefined}
              aria-label={t('extensions.reload')}
              title={t('extensions.reload')}
              onClick={(): void => void handleReload()}
            >
              <RefreshCw className={cn('size-4', spinning && 'spin-once')} />
            </Button>
            {showDevActions ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={(): void => void handlePickDevFolder()}
              >
                <FolderOpen className="mr-1.5 size-4" />
                {t('extensions.loadDevFolder')}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              className={phoneLayout ? 'h-11' : undefined}
              onClick={(): void => void handlePickPackage()}
            >
              <PackagePlus className="mr-1.5 size-4" />
              {t('extensions.installPackage')}
            </Button>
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
        {!snapshot.initialized ? null : count === 0 ? (
          <div className="flex h-full flex-col items-center justify-center pb-16 text-center animate-in fade-in-0 duration-150 ease-out motion-reduce:animate-none">
            <Puzzle className="mb-4 size-12 text-muted-foreground/50" />
            <p className="text-sm font-medium">{t('extensions.emptyTitle')}</p>
            <p className="mt-1 max-w-sm text-xs text-muted-foreground">
              {t('extensions.emptyDescription')}
            </p>
            <Button
              type="button"
              size="sm"
              className="mt-5"
              onClick={(): void => void handlePickPackage()}
            >
              <PackagePlus className="mr-1.5 size-4" />
              {t('extensions.installPackage')}
            </Button>
          </div>
        ) : (
          <div className="animate-in divide-y divide-border duration-150 fade-in-0 motion-reduce:animate-none">
            {snapshot.extensions.map((record: ExtensionRuntimeRecord): JSX.Element => {
              const { installed, status, error } = record
              const { manifest } = installed
              const isBusy: boolean = busyId === manifest.id
              const isLeaving: boolean = leavingIds.has(manifest.id)
              const displayName: string = manifest.name ?? manifest.id
              const settingsSchema: ExtensionSettingsDefinition | undefined =
                snapshot.settingsSchemas[manifest.id]
              const extensionPages: RegisteredPage[] = snapshot.pages.filter(
                (page: RegisteredPage): boolean => page.extensionId === manifest.id
              )
              const metaParts: string[] = [manifest.id]
              if (manifest.author) metaParts.push(manifest.author)

              return (
                <ContextMenu key={manifest.id}>
                  <ContextMenuTrigger className={phoneLayout ? 'block' : undefined}>
                    <div
                      className={cn(
                        'grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none',
                        !phoneLayout && '-mx-2',
                        isLeaving ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'
                      )}
                    >
                      <div className="min-h-0 overflow-hidden">
                        <div className={phoneLayout ? 'pb-3' : undefined}>
                          <div
                            className={cn(
                              'group relative flex items-center gap-3 rounded-md px-2 py-3.5 transition-colors hover:bg-accent/50',
                              phoneLayout &&
                                'rounded-xl border bg-card px-3.5 py-3 shadow-xs hover:bg-card'
                            )}
                          >
                            <span className="relative flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                              <Puzzle className="size-5" />
                              <span
                                title={statusLabel(t, status)}
                                className={cn(
                                  'absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full ring-2 ring-background',
                                  status === 'active' && 'bg-emerald-500',
                                  status === 'error' && 'bg-destructive',
                                  (status === 'disabled' || status === 'inactive') &&
                                    'bg-muted-foreground/40'
                                )}
                              />
                            </span>

                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span
                                  className={cn(
                                    'truncate text-sm font-medium',
                                    !installed.enabled && 'text-muted-foreground'
                                  )}
                                >
                                  {displayName}
                                </span>
                                <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                                  v{manifest.version}
                                </span>
                                {installed.isDev ? (
                                  <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-amber-700 dark:text-amber-300">
                                    {t('extensions.devBadge')}
                                  </span>
                                ) : null}
                              </div>
                              {manifest.description ? (
                                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                  {manifest.description}
                                </p>
                              ) : null}
                              <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground/75">
                                {metaParts.join(' · ')}
                              </p>
                              {extensionPages.length > 0 ? (
                                <div className="mt-2 flex flex-wrap gap-1.5">
                                  {extensionPages.map(
                                    (page: RegisteredPage): JSX.Element => (
                                      <Button
                                        key={page.id}
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-7 gap-1 px-2 text-xs"
                                        onClick={(): void => void navigate(page.routePath)}
                                      >
                                        <span>{page.title}</span>
                                        <ArrowUpRight className="size-3" />
                                      </Button>
                                    )
                                  )}
                                </div>
                              ) : null}
                              {error ? (
                                <p className="mt-1.5 rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1 font-mono text-[11px] text-destructive">
                                  {error}
                                </p>
                              ) : null}
                            </div>

                            <div className="flex shrink-0 items-center gap-2">
                              {settingsSchema ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className={cn(
                                    'size-8 text-muted-foreground transition-opacity hover:text-foreground motion-reduce:transition-none',
                                    mobileRuntime
                                      ? 'opacity-100'
                                      : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
                                  )}
                                  disabled={isBusy}
                                  aria-label={t('extensions.settingsAction')}
                                  title={t('extensions.settingsAction')}
                                  onClick={(): void =>
                                    void handleOpenSettings(record, settingsSchema)
                                  }
                                >
                                  <Settings className="size-4" />
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className={cn(
                                  'size-8 text-muted-foreground transition-opacity hover:text-destructive motion-reduce:transition-none',
                                  mobileRuntime
                                    ? 'opacity-100'
                                    : 'opacity-0 group-focus-within:opacity-100 group-hover:opacity-100'
                                )}
                                disabled={isBusy}
                                aria-label={t('extensions.uninstall')}
                                title={t('extensions.uninstall')}
                                onClick={(): void => setPendingUninstall(record)}
                              >
                                <Trash2 className="size-4" />
                              </Button>
                              <Switch
                                checked={installed.enabled}
                                disabled={isBusy}
                                aria-label={displayName}
                                onCheckedChange={(checked: boolean): void =>
                                  void handleToggle(record, checked)
                                }
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent>
                    {settingsSchema ? (
                      <ContextMenuItem
                        disabled={isBusy}
                        onSelect={(): void => void handleOpenSettings(record, settingsSchema)}
                      >
                        {t('extensions.settingsAction')}
                      </ContextMenuItem>
                    ) : null}
                    <ContextMenuItem
                      disabled={isBusy}
                      onSelect={(): void => void handleToggle(record, !installed.enabled)}
                    >
                      {installed.enabled
                        ? t('extensions.disableAction')
                        : t('extensions.enableAction')}
                    </ContextMenuItem>
                    <ContextMenuItem
                      disabled={isBusy}
                      className="text-destructive focus:text-destructive"
                      onSelect={(): void => setPendingUninstall(record)}
                    >
                      {t('extensions.uninstall')}
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )
            })}
          </div>
        )}
      </div>

      <AlertDialog
        open={pendingInstall !== null}
        onOpenChange={(open: boolean): void => {
          if (!open && !installing) setPendingInstall(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <ShieldAlert className="size-5 text-amber-500" />
              {pendingInstall?.alreadyInstalled
                ? t('extensions.trustDialogUpdateTitle')
                : t('extensions.trustDialogTitle')}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('extensions.trustDialogWarning')}</AlertDialogDescription>
          </AlertDialogHeader>
          {pendingInstall ? (
            <div className="space-y-1.5 rounded-lg border bg-muted/30 p-3 text-xs">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('extensions.extensionIdLabel')}</span>
                <span className="font-mono font-medium">{pendingInstall.manifest.id}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('extensions.versionLabel')}</span>
                <span className="font-mono">
                  {pendingInstall.installedVersion
                    ? `${pendingInstall.installedVersion} → ${pendingInstall.manifest.version}`
                    : pendingInstall.manifest.version}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('extensions.authorLabel')}</span>
                <span>{pendingInstall.manifest.author || t('extensions.unknownAuthor')}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('extensions.sourceLabel')}</span>
                <span className="max-w-[260px] truncate font-mono" title={pendingInstall.source}>
                  {pendingInstall.source}
                </span>
              </div>
              {pendingInstall.sha256 ? (
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{t('extensions.sha256Label')}</span>
                  <span className="max-w-[260px] truncate font-mono" title={pendingInstall.sha256}>
                    {pendingInstall.sha256}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={installing}>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={installing}
              onClick={(): void => void handleConfirmInstall()}
            >
              {pendingInstall?.alreadyInstalled
                ? t('extensions.trustDialogUpdateConfirm')
                : t('extensions.trustDialogConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingUninstall !== null}
        onOpenChange={(open: boolean): void => {
          if (!open) setPendingUninstall(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('extensions.uninstallTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingUninstall
                ? t('extensions.uninstallDescription', {
                    name:
                      pendingUninstall.installed.manifest.name ??
                      pendingUninstall.installed.manifest.id
                  })
                : ''}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {pendingUninstall?.installed.isDev ? (
            <p className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              {t('extensions.uninstallDevNote')}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(): void => void handleConfirmUninstall()}
            >
              {t('extensions.uninstall')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={settingsTarget !== null}
        onOpenChange={(open: boolean): void => {
          if (!open && !savingSettings) setSettingsTarget(null)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          {settingsTarget ? (
            <>
              <DialogHeader>
                <DialogTitle>
                  {t('extensions.settingsTitle', { name: settingsTarget.name })}
                </DialogTitle>
                <DialogDescription>
                  {settingsTarget.schema.description || settingsTarget.extensionId}
                </DialogDescription>
              </DialogHeader>
              <div className="max-h-[60vh] space-y-4 overflow-y-auto py-1">
                {settingsTarget.schema.fields.map((field: ExtensionSettingField): JSX.Element => {
                  const value = settingsValues[field.key] ?? field.defaultValue
                  if (field.type === 'boolean') {
                    return (
                      <div
                        key={field.key}
                        className="flex items-center justify-between gap-4 rounded-lg border bg-muted/20 px-3.5 py-2.5"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium">{field.label}</p>
                          {field.description ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {field.description}
                            </p>
                          ) : null}
                        </div>
                        <Switch
                          checked={Boolean(value)}
                          aria-label={field.label}
                          onCheckedChange={(checked: boolean): void =>
                            setSettingsValues((prev) => ({ ...prev, [field.key]: checked }))
                          }
                        />
                      </div>
                    )
                  }
                  if (field.type === 'select' && field.options) {
                    return (
                      <label key={field.key} className="block space-y-1.5">
                        <span className="text-xs font-medium text-muted-foreground">
                          {field.label}
                        </span>
                        <select
                          value={String(value)}
                          onChange={(event): void =>
                            setSettingsValues((prev) => ({
                              ...prev,
                              [field.key]: event.target.value
                            }))
                          }
                          className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        >
                          {field.options.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {field.description ? (
                          <p className="text-xs text-muted-foreground">{field.description}</p>
                        ) : null}
                      </label>
                    )
                  }
                  return (
                    <label key={field.key} className="block space-y-1.5">
                      <span className="text-xs font-medium text-muted-foreground">
                        {field.label}
                      </span>
                      <Input
                        type={
                          field.type === 'password'
                            ? 'password'
                            : field.type === 'number'
                              ? 'number'
                              : 'text'
                        }
                        step={field.type === 'number' ? 'any' : undefined}
                        value={String(value)}
                        placeholder={field.placeholder}
                        onChange={(event): void => {
                          const nextVal: string | number =
                            field.type === 'number'
                              ? Number(event.target.value)
                              : event.target.value
                          setSettingsValues((prev) => ({ ...prev, [field.key]: nextVal }))
                        }}
                      />
                      {field.description ? (
                        <p className="text-xs text-muted-foreground">{field.description}</p>
                      ) : null}
                    </label>
                  )
                })}
              </div>
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  disabled={savingSettings}
                  onClick={(): void => setSettingsTarget(null)}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  type="button"
                  disabled={savingSettings}
                  onClick={(): void => void handleSaveSettings()}
                >
                  {t('common.save')}
                </Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {notice ? (
        <Toast
          key={notice.id}
          message={notice.message}
          variant={notice.variant}
          closeLabel={t('common.close')}
          onDismiss={(): void => setNotice(null)}
        />
      ) : null}
    </div>
  )
}

function statusLabel(t: (key: string) => string, status: ExtensionRuntimeRecord['status']): string {
  switch (status) {
    case 'active':
      return t('extensions.statusActive')
    case 'disabled':
      return t('extensions.statusDisabled')
    case 'error':
      return t('extensions.statusError')
    case 'inactive':
      return t('extensions.statusInactive')
  }
}
