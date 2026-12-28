/**
 * Invisible component that keeps the appearance choices applied while the app runs.
 *
 * Role: mounted once in `main.tsx`. Derived from AION_Agents chat-ui `components/theme/FontSizeSync.tsx`
 * (commit c860fcd, Apache-2.0). The inline scripts in `index.html` set theme, font and text size before the
 * first paint; this re-applies the text size after load (it also migrates the old storage key) and, with
 * the "same as the system" theme, follows the system when it switches between light and dark.
 */
import { useEffect } from 'react'
import { applyChatFontSize, readChatFontSize } from './chat-font-scale'
import { watchSystemTheme } from './chat-theme'

export function AppearanceSync() {
  useEffect(() => {
    applyChatFontSize(readChatFontSize())
    return watchSystemTheme()
  }, [])
  return null
}
