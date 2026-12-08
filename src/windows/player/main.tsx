import '@/assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { FrontendErrorBoundary } from '@/components/FrontendErrorBoundary'
import { ExtensionHostProvider } from '@/extensions'
import { initializeFrontendLogging, logger } from '@/lib/logger'
import '@/i18n'

initializeFrontendLogging('player')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FrontendErrorBoundary>
      <ExtensionHostProvider windowTarget="player">
        <App />
      </ExtensionHostProvider>
    </FrontendErrorBoundary>
  </StrictMode>
)

logger.info('react.render_requested')
