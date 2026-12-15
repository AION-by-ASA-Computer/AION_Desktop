/**
 * Root component: composition root of the data ports, the app frame and the route table.
 *
 * Routes: `/` redirects to a fresh `/c/<uuid>` (a new, empty conversation); `/c/:id` is the chat
 * (placeholder until Phase 4); `/models`, `/settings`, `/settings/providers` and `/debug` are the
 * desktop screens. Everything renders inside `MainShell` so the conversation sidebar is always
 * there. Unknown paths fall back to a new chat, like the web app.
 */
import { useEffect } from 'react'
import { DataProvider } from '@/data/DataProvider'
import { MainShell } from '@/shell/MainShell'
import ChatPlaceholder from '@/screens/ChatPlaceholder'
import Models from '@/screens/Models'
import PiDebug from '@/screens/PiDebug'
import ProviderKeys from '@/screens/ProviderKeys'
import Settings from '@/screens/Settings'
import { usePathname, useRouter } from '@/router'
import { randomUUID } from '@/lib/uuid'

/** Replace the current URL with a new conversation id (replace, so Back does not loop to `/`). */
function RedirectToNewChat() {
  const router = useRouter()
  useEffect(() => {
    router.replace(`/c/${randomUUID()}`)
  }, [router])
  return null
}

/** Pick the screen for a pathname. */
function Routes() {
  const pathname = usePathname()
  if (pathname.startsWith('/c/')) return <ChatPlaceholder />
  if (pathname === '/settings/providers') return <ProviderKeys />
  if (pathname === '/settings') return <Settings />
  if (pathname === '/models') return <Models />
  if (pathname === '/debug') return <PiDebug />
  return <RedirectToNewChat />
}

export default function App() {
  return (
    <DataProvider>
      <MainShell>
        <Routes />
      </MainShell>
    </DataProvider>
  )
}
