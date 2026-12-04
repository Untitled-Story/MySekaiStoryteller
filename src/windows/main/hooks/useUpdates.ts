import { useContext } from 'react'
import { UpdatesContext, type UpdatesState } from '@/windows/main/hooks/updatesContext'

export function useUpdates(): UpdatesState {
  const context = useContext(UpdatesContext)
  if (!context) {
    throw new Error('useUpdates must be used within UpdatesProvider')
  }
  return context
}
