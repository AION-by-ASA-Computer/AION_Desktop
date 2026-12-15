/**
 * Root component of the AION Desktop UI: picks the screen for the current path.
 *
 * Routes:
 *  - `/`                      vendor `app/page.tsx`: redirects to a fresh `/c/<uuid>`.
 *  - `/c/:conversationId`     our `DesktopMainShell` (a copy of the vendor `MainShell` plus a
 *                             Desktop navigation bar under the sidebar) + vendor `ChatWorkspace`:
 *                             the whole chat screen (sidebar, composer, timeline, plans...) as in
 *                             the AION web app. Data comes from the local backend.
 *  - `/models`                models pi can use, in the same `DesktopMainShell`.
 *  - `/settings[/providers]`  provider API keys (desktop-only screen; the vendor's sidebar links
 *                             its "Settings" entry to `/settings`).
 *  - `/debug`                 pi diagnostics.
 *
 * The path comes from the small History-API router in `./router` (the same one that backs the
 * `next/navigation` shim used by the vendor components). Unknown paths fall back to `/`.
 */
import { lazy, Suspense } from 'react'
import { usePathname } from 'next/navigation'
import HomePage from '@/app/page'
import { ChatWorkspace } from '@/components/chat/ChatWorkspace'
import { DesktopMainShell } from './screens/DesktopMainShell'
import { DesktopShell } from './screens/DesktopShell'

// Secondary screens are loaded on demand to keep the first load small.
const ProviderKeys = lazy(() => import('./screens/ProviderKeys'))
const Models = lazy(() => import('./screens/Models'))
const PiDebug = lazy(() => import('./screens/PiDebug'))

/** Matches `/c/<id>` and captures the (URL-encoded) conversation id. */
const CONVERSATION_PATH = /^\/c\/([^/]+)\/?$/

/** Renders the screen for the current path. */
export default function App() {
  const path = usePathname()

  const conversation = CONVERSATION_PATH.exec(path)
  if (conversation) {
    return (
      <DesktopMainShell>
        <ChatWorkspace conversationId={decodeURIComponent(conversation[1])} />
      </DesktopMainShell>
    )
  }
  if (path === '/models') {
    // Same frame as the chat, so the conversation list stays on the left.
    return (
      <DesktopMainShell>
        <Suspense fallback={null}>
          <Models />
        </Suspense>
      </DesktopMainShell>
    )
  }
  if (path === '/settings' || path === '/settings/providers') {
    return (
      <Suspense fallback={null}>
        <ProviderKeys />
      </Suspense>
    )
  }
  if (path === '/debug') {
    return (
      <Suspense fallback={null}>
        <DesktopShell>
          <div className="h-full overflow-y-auto">
            <PiDebug />
          </div>
        </DesktopShell>
      </Suspense>
    )
  }
  return <HomePage />
}
