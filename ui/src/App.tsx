/**
 * Root component: composition root of the data ports, the app frame and the route table.
 *
 * Routes: `/` redirects to a fresh `/c/<uuid>` (a new, empty conversation); `/c/:id` is the chat
 * (`ChatView`); `/models`, `/profiles` (the user's agents), `/plugins`, `/schedules` (automations), `/projects` (project list), `/projects/<slug>` (one project) and `/settings` are the desktop screens. Everything renders inside `MainShell` so the conversation sidebar is always
 * there. Unknown paths fall back to a new chat, like the web app.
 */
import { useEffect } from 'react'
import { DataProvider } from '@/data/DataProvider'
import { MainShell } from '@/shell/MainShell'
import { ChatView } from '@/chat/ChatView'
import Agents from '@/screens/Agents'
import Plugins from '@/screens/Plugins'
import Schedules from '@/screens/Schedules'
import Projects from '@/screens/Projects'
import Models from '@/screens/Models'
import Settings from '@/screens/Settings'
import { useConversationIdFromPath } from '@/shell/use-conversation-threads'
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

/** The chat of the id in the URL; `key` remounts it per chat so no state leaks between chats. */
function ChatRoute() {
  const id = useConversationIdFromPath()
  return id ? <ChatView key={id} conversationId={id} /> : null
}

/** Pick the screen for a pathname. */
function Routes() {
  const pathname = usePathname()
  if (pathname.startsWith('/c/')) return <ChatRoute />
  if (pathname === '/settings') return <Settings />
  if (pathname === '/models') return <Models />
  if (pathname === '/profiles') return <Agents />
  if (pathname === '/plugins') return <Plugins />
  if (pathname === '/schedules') return <Schedules />
  if (pathname === '/projects' || pathname.startsWith('/projects/')) return <Projects />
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
