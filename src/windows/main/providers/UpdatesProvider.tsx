import { useCallback, useEffect, useMemo, useRef, useState, type JSX, type ReactNode } from 'react'
import { useSettings } from '@/settings/useSettings'
import { describeError, logger } from '@/lib/logger'
import {
  fetchAvailableUpdate,
  UPDATE_CHECK_INTERVAL_MS,
  type AvailableUpdate
} from '@/lib/updateCheck'
import {
  UpdatesContext,
  type UpdateCheckStatus,
  type UpdatesState
} from '@/windows/main/hooks/updatesContext'

const STARTUP_CHECK_DELAY_MS: number = 4_000

export function UpdatesProvider({ children }: { children: ReactNode }): JSX.Element {
  const { loaded, agreementAccepted, updates, setUpdates } = useSettings()
  const [status, setStatus] = useState<UpdateCheckStatus>('idle')
  const [update, setUpdate] = useState<AvailableUpdate | null>(null)
  const [noticeVisible, setNoticeVisible] = useState<boolean>(false)
  const startupCheckScheduledRef = useRef<boolean>(false)
  const startupTimerRef = useRef<number | null>(null)
  const checkInFlightRef = useRef<boolean>(false)
  const updatesRef = useRef(updates)

  useEffect((): void => {
    updatesRef.current = updates
  }, [updates])

  const cancelStartupTimer = useCallback((): void => {
    if (startupTimerRef.current === null) return
    window.clearTimeout(startupTimerRef.current)
    startupTimerRef.current = null
  }, [])

  const runCheck = useCallback(
    async (manual: boolean): Promise<void> => {
      if (checkInFlightRef.current) return
      checkInFlightRef.current = true
      // A manual check supersedes the pending startup check instead of running twice.
      if (manual) cancelStartupTimer()
      setStatus('checking')
      logger.info('updates.check_started', { manual })
      try {
        const available: AvailableUpdate | null = await fetchAvailableUpdate(__APP_VERSION__)
        setUpdates({ ...updatesRef.current, lastCheckedAt: Date.now() })
        setUpdate(available)
        setStatus(available ? 'available' : 'upToDate')
        const skipped: boolean =
          available !== null && available.tag === updatesRef.current.skippedVersion
        setNoticeVisible(available !== null && (manual || !skipped))
        logger.info('updates.check_completed', { manual, latest: available?.tag ?? null })
      } catch (error: unknown) {
        setStatus('error')
        logger.warn('updates.check_failed', { manual, error: describeError(error) })
      } finally {
        checkInFlightRef.current = false
      }
    },
    [cancelStartupTimer, setUpdates]
  )

  useEffect((): (() => void) | void => {
    // The app does not reach out before the agreement has been accepted.
    if (!loaded || !agreementAccepted || startupCheckScheduledRef.current) return
    startupCheckScheduledRef.current = true
    const isDue = (): boolean => {
      const { autoCheck, lastCheckedAt } = updatesRef.current
      return autoCheck && Date.now() - lastCheckedAt >= UPDATE_CHECK_INTERVAL_MS
    }
    if (!isDue()) return
    startupTimerRef.current = window.setTimeout((): void => {
      startupTimerRef.current = null
      // The settings may have changed while waiting, for example auto-check turned off.
      if (isDue()) void runCheck(false)
    }, STARTUP_CHECK_DELAY_MS)
    return (): void => {
      cancelStartupTimer()
      startupCheckScheduledRef.current = false
    }
  }, [agreementAccepted, cancelStartupTimer, loaded, runCheck])

  const checkNow = useCallback((): Promise<void> => runCheck(true), [runCheck])

  const dismissNotice = useCallback((): void => setNoticeVisible(false), [])

  const skipUpdate = useCallback((): void => {
    if (update) setUpdates({ ...updatesRef.current, skippedVersion: update.tag })
    setNoticeVisible(false)
  }, [setUpdates, update])

  const value: UpdatesState = useMemo(
    () => ({ status, update, noticeVisible, checkNow, dismissNotice, skipUpdate }),
    [status, update, noticeVisible, checkNow, dismissNotice, skipUpdate]
  )

  return <UpdatesContext.Provider value={value}>{children}</UpdatesContext.Provider>
}
