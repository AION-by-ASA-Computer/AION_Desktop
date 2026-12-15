/**
 * Entry point of the UI: loads the global styles, mounts the language and font-size sync
 * components (they apply the stored preferences after load) and renders `App`.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import 'katex/dist/katex.min.css'
import '@/styles/globals.css'
import '@/styles/desktop.css'
import { LanguageSync } from '@/i18n/LanguageSync'
import { FontSizeSync } from '@/lib/theme/FontSizeSync'
import App from './App'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageSync />
    <FontSizeSync />
    <App />
  </StrictMode>,
)
