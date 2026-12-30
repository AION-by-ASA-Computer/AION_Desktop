/**
 * Entry point of the UI: loads the global styles, mounts the language and appearance sync
 * components (they apply the stored preferences after load), refuses files dropped outside a drop zone
 * and renders `App`.
 */
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/inter'
import 'katex/dist/katex.min.css'
import '@/styles/globals.css'
import '@/styles/desktop.css'
import { LanguageSync } from '@/i18n/LanguageSync'
import { AppearanceSync } from '@/lib/theme/AppearanceSync'
import { installFileDropGuard } from '@/lib/file-drop-guard'
import App from './App'

installFileDropGuard()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <LanguageSync />
    <AppearanceSync />
    <App />
  </StrictMode>,
)
