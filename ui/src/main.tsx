/**
 * Entry point of the UI: loads the global styles, mounts the language and font-size sync
 * components of chat-ui (they apply the stored preferences after load) and renders `App`.
 * `BrandingSync` is deliberately not mounted: it fetches the tenant branding from a server,
 * and the Desktop has none. The local backend (fetch wrapper that answers chat-ui's HTTP calls
 * from pi) is installed before rendering.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/app.css'
import { CurrentUserProvider } from '@/lib/auth/current-user'
import { LanguageSync } from '@/components/i18n/LanguageSync'
import { FontSizeSync } from '@/components/theme/FontSizeSync'
import { installLocalBackend } from './backend/local/install'
import App from './App.tsx'

// Must run before the first render: chat-ui starts fetching as soon as it mounts.
installLocalBackend()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageSync />
    <FontSizeSync />
    {/* The vendor root layout wraps pages in AuthGate (login); the desktop has no login, so only
        the user context is mounted. It reads /auth/me, answered by the local backend. */}
    <CurrentUserProvider>
      <App />
    </CurrentUserProvider>
  </StrictMode>,
)
