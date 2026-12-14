import { createContext } from 'react'
import { extensionHost, type ExtensionHost } from './host'

export const ExtensionHostContext = createContext<ExtensionHost>(extensionHost)
