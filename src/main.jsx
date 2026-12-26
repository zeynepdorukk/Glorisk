import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import 'leaflet/dist/leaflet.css'
import '@fontsource-variable/geist'
import './index.css'
import App from './App.jsx'
import AuthProvider from './auth/AuthProvider.jsx'
import { initErrorMonitoring } from './lib/errorReporter.js'
import { I18nProvider } from './i18n.jsx'

// No-op unless VITE_SENTRY_DSN is configured; never blocks first paint.
initErrorMonitoring()
import { TooltipProvider } from './components/ui/tooltip.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <I18nProvider>
      <TooltipProvider>
        <AuthProvider>
          <App />
        </AuthProvider>
      </TooltipProvider>
    </I18nProvider>
  </StrictMode>,
)
