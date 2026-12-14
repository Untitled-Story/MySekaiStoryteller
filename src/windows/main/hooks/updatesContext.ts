import { createContext } from 'react'
import type { AvailableUpdate } from '@/lib/updateCheck'

export type UpdateCheckStatus = 'idle' | 'checking' | 'upToDate' | 'available' | 'error'

export type UpdatesState = {
  status: UpdateCheckStatus
  update: AvailableUpdate | null
  /** Whether the reminder banner should currently be shown. */
  noticeVisible: boolean
  checkNow: () => Promise<void>
  dismissNotice: () => void
  skipUpdate: () => void
}

export const UpdatesContext = createContext<UpdatesState | null>(null)
