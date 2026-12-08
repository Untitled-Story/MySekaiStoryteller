import '@/assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { FrontendErrorBoundary } from '@/components/FrontendErrorBoundary'
import { ExtensionHostProvider } from '@/extensions'
import { initializeFrontendLogging, logger } from '@/lib/logger'
import { EditorRoot } from './EditorRoot'
import '@/i18n'

initializeFrontendLogging('editor')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <FrontendErrorBoundary>
      <ExtensionHostProvider windowTarget="editor">
        <EditorRoot />
      </ExtensionHostProvider>
    </FrontendErrorBoundary>
  </StrictMode>
)

logger.info('react.render_requested')
