/**
 * Root component: composition root of the data ports, the app frame and the route table.
 *
 * Routes: `/` redirects to a fresh `/c/<uuid>` (a new, empty conversation); `/c/:id` is the chat
 * (`ChatView`); `/profiles` (the user's agents), `/plugins`, `/schedules` (automations), `/projects` (project list), `/projects/<slug>` (one project) and `/settings`, `/settings/<section>` are the desktop screens. `/models`, the old address of the models, opens their section of the settings. Everything renders inside `MainShell` so the conversation sidebar is always
 * there. Unknown paths fall back to a new chat, like the web app.
 *
 * Only the chat is in the main file, because the app opens on it. The other screens are separate files: they are read
 * from disk shortly after the start, so the first paint does not wait for them and opening one is still immediate.
 */
import { lazy, Suspense, useEffect } from 'react'
import { DataProvider } from '@/data/DataProvider'
import { MainShell } from '@/shell/MainShell'
import { ChatView } from '@/chat/ChatView'
import { useConversationIdFromPath } from '@/shell/use-conversation-threads'
import { usePathname, useRouter } from '@/router'
import { randomUUID } from '@/lib/uuid'

/** How to load each screen that is not the chat; loading one twice costs nothing. */
const SCREENS = {
  agents: () => import('@/screens/Agents'),
  plugins: () => import('@/screens/Plugins'),
  schedules: () => import('@/screens/Schedules'),
  projects: () => import('@/screens/Projects'),
  settings: () => import('@/screens/Settings'),
}
const Agents = lazy(SCREENS.agents)
const Plugins = lazy(SCREENS.plugins)
const Schedules = lazy(SCREENS.schedules)
const Projects = lazy(SCREENS.projects)
const Settings = lazy(SCREENS.settings)

/** Wait after the start before loading the other screens: long enough for the chat to be on screen and usable. */
const PRELOAD_DELAY_MS = 1500

/** Replace the current URL with a new conversation id (replace, so Back does not loop to `/`). */
function RedirectToNewChat() {
  const router = useRouter()
  useEffect(() => {
    router.replace(`/c/${randomUUID()}`)
  }, [router])
  return null
}

/** The models moved into the settings: `/models` keeps working, tab included (`?tab=`). */
function RedirectToModels() {
  const router = useRouter()
  useEffect(() => {
    router.replace(`/settings/models${window.location.search}`)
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
  if (pathname === '/settings' || pathname.startsWith('/settings/')) return <Settings />
  if (pathname === '/models') return <RedirectToModels />
  if (pathname === '/profiles') return <Agents />
  if (pathname === '/plugins') return <Plugins />
  if (pathname === '/schedules') return <Schedules />
  if (pathname === '/projects' || pathname.startsWith('/projects/')) return <Projects />
  return <RedirectToNewChat />
}

export default function App() {
  useEffect(() => {
    // A failure here is not reported: opening that screen tries again and shows it.
    const timer = setTimeout(() => Object.values(SCREENS).forEach((load) => void load().catch(() => {})), PRELOAD_DELAY_MS)
    return () => clearTimeout(timer)
  }, [])

  return (
    <DataProvider>
      <MainShell>
        {/* Inside the shell: the sidebar stays in place if a screen is opened before it is loaded. */}
        <Suspense fallback={null}>
          <Routes />
        </Suspense>
      </MainShell>
    </DataProvider>
  )
}
