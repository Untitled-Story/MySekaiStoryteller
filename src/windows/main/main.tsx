import '@/assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { HashRouter } from 'react-router'
import { FrontendErrorBoundary } from '@/components/FrontendErrorBoundary'
import { ExtensionHostProvider, type ExtensionWindowTarget } from '@/extensions'
import { initializeFrontendLogging, logger } from '@/lib/logger'
import { prefersInAppNavigation } from '@/lib/platform'
import '@/i18n'

initializeFrontendLogging('main')

function resolveInitialWindowTarget(): ExtensionWindowTarget {
  if (!prefersInAppNavigation() || typeof window === 'undefined') return 'main'
  const hashPath: string = window.location.hash.replace(/^#/, '')
  if (hashPath.startsWith('/editor/')) return 'editor'
  if (hashPath.startsWith('/player/')) return 'player'
  return 'main'
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FrontendErrorBoundary>
      <ExtensionHostProvider windowTarget={resolveInitialWindowTarget()}>
        <HashRouter>
          <App />
        </HashRouter>
      </ExtensionHostProvider>
    </FrontendErrorBoundary>
  </StrictMode>
)

logger.info('react.render_requested')
