import type { JSX, ReactNode } from 'react'
import { useEffect } from 'react'
import { extensionHost, type ExtensionHost } from './host'
import { ExtensionHostContext } from './extensionHostContext'
import { ExtensionUiHost } from './ExtensionUiHost'
import type { ExtensionWindowTarget } from './types'

export function ExtensionHostProvider({
  windowTarget,
  host = extensionHost,
  children
}: {
  windowTarget: ExtensionWindowTarget
  host?: ExtensionHost
  children: ReactNode
}): JSX.Element {
  useEffect((): (() => void) => {
    void host.start(windowTarget)
    return (): void => {
      host.stop()
    }
  }, [host, windowTarget])

  return (
    <ExtensionHostContext.Provider value={host}>
      {children}
      <ExtensionUiHost />
    </ExtensionHostContext.Provider>
  )
}
