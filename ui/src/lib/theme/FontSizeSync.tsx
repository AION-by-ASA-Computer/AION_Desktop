/**
 * Invisible component that re-applies the stored chat font size after mount.
 *
 * Role: mounted once in `main.tsx`. Derived from AION_Agents chat-ui `components/theme/FontSizeSync.tsx`
 * (commit c860fcd, Apache-2.0). The inline script in `index.html` sets the size before first paint;
 * this keeps the CSS variables in step with the stored value when the settings slider changes it.
 */
import { useEffect } from 'react'
import { applyChatFontSize, readChatFontSize } from './chat-font-scale'

export function FontSizeSync() {
  useEffect(() => {
    applyChatFontSize(readChatFontSize())
  }, [])
  return null
}
