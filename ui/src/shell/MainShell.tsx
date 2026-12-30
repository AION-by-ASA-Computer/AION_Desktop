/**
 * Window frame of the desktop app: conversation sidebar, header, content and
 * the (still empty) right dock. One-line notices sit above the content: Git Bash missing (Windows only)
 * and a newer version available (`UpdateNotice`).
 *
 * Role: the desktop counterpart of chat-ui's `MainShell`. It mounts `ShellProvider` and wires the
 * pieces together: `Sidebar` gets its data and actions from the shell context,
 * `AppShell` lays everything out, and `VersionTag` floats in
 * the content corner. The header slot is owned by the screen (the chat view fills it in Phase 4);
 * while a screen leaves it empty, a default {@link ChatHeader} is shown. The sidebar is collapsed and
 * expanded from the sidebar itself; the header only opens it on narrow windows. Not ported: web `RuntimeSettingsLoader` and
 * `TuningsDeepLink` (no runtime-settings backend, no tunings settings tab on the desktop).
 *
 * Project chats are not in the sidebar list (`actions.threads` excludes them), so for the open chat
 * the shell summary is fetched on its own ({@link useCurrentChatSummary}): it gives the header the
 * title and the project badge.
 *
 * Used by: `App.tsx`, around every route.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useData } from '@/data/data-context'
import { PROJECTS_CHANGED_EVENT } from '@/data/projects'
import type { ConversationSummary } from '@/domain/entities'
import { useChatExporter } from '@/chat-export/use-chat-exporter'
import { ChatHeader } from '@/shell/ChatHeader'
import { GitBashNotice } from '@/shell/GitBashNotice'
import { UpdateNotice } from '@/shell/UpdateNotice'
import { AppShell } from '@/shell/AppShell'
import { useBackgroundWork } from '@/shell/background-work'
import { useAgentNotifications } from '@/shell/notifications/agent-notifications'
import { ShellProvider } from '@/shell/ShellProvider'
import { VersionTag } from '@/shell/VersionTag'
import { Sidebar } from '@/shell/Sidebar/Sidebar'
import { useShellActions, useShellChrome, useSidebarOpen } from '@/shell/shell-context'
import { useT } from '@/i18n/use-t'
import { useIsLgUp } from '@/lib/hooks/use-breakpoint'
import type { ShellSection } from '@/shell/use-conversation-threads'

/** Header title key per non-chat section (the chat shows the conversation title instead). */
const SECTION_TITLE_KEY: Partial<Record<ShellSection, string>> = {
  profiles: 'desktop.nav.agents',
  projects: 'sidebar.projects',
  settings: 'sidebar.settings',
}

/**
 * Summary of the open chat for the header. A chat of the main list comes straight from `threads`; any
 * other (a project chat) is fetched with `conversations.get`, again whenever the list or a project
 * changes (a rename refreshes `threads`, so the fetched title follows it). Null when not on a chat or
 * before the chat exists in the index.
 */
function useCurrentChatSummary(onChat: boolean, currentId: string, threads: ConversationSummary[]): ConversationSummary | null {
  const { conversations } = useData()
  const listed = onChat ? (threads.find((c) => c.id === currentId) ?? null) : null
  const [fetched, setFetched] = useState<ConversationSummary | null>(null)
  const [projectsVersion, setProjectsVersion] = useState(0)

  // A project rename or deletion changes the badge: refetch on the projects broadcast.
  useEffect(() => {
    const bump = () => setProjectsVersion((v) => v + 1)
    window.addEventListener(PROJECTS_CHANGED_EVENT, bump)
    return () => window.removeEventListener(PROJECTS_CHANGED_EVENT, bump)
  }, [])

  const needsFetch = onChat && !listed && Boolean(currentId)
  useEffect(() => {
    if (!needsFetch) return
    let alive = true
    conversations
      .get(currentId)
      .then((summary) => alive && setFetched(summary))
      .catch(() => alive && setFetched(null))
    return () => {
      alive = false
    }
  }, [needsFetch, conversations, currentId, threads, projectsVersion])

  if (!onChat) return null
  if (listed) return listed
  // Ignore a stale answer for the previous chat while the new fetch runs.
  return fetched?.id === currentId ? fetched : null
}

/** The shell proper; reads the shell context, so it must sit inside `ShellProvider`. */
function MainShellInner({ children }: { children: ReactNode }) {
  const actions = useShellActions()
  const chrome = useShellChrome()
  const sidebarOpen = useSidebarOpen()
  const isLgUp = useIsLgUp()
  const t = useT()
  const exporter = useChatExporter()
  // System notifications of every chat, whatever page is open.
  useAgentNotifications()
  // The shell must know about running turns before it lets a closed window end the app.
  useBackgroundWork()

  // Below lg the sidebar is a drawer, not a rail: only wide windows can be "collapsed".
  const sidebarCollapsed = !sidebarOpen && isLgUp

  const onChat = actions.activeSection === 'chat'
  const currentChat = useCurrentChatSummary(onChat, actions.currentId, actions.threads)
  const chatTitle = currentChat?.title ?? null
  const chatProject =
    currentChat?.project_slug && currentChat.project_name
      ? { slug: currentChat.project_slug, name: currentChat.project_name, color: currentChat.project_color }
      : null
  const sectionKey = SECTION_TITLE_KEY[actions.activeSection]

  // Default header used until a screen installs its own through `setHeader`. The dock toggle only
  // appears on the chat route, the only one that will have panels (Phase 5).
  const defaultHeader = (
    <ChatHeader
      conversationId={onChat ? actions.currentId : undefined}
      // On wide windows the sidebar (or its rail) is always visible and has its own toggle. Below lg
      // the closed drawer is off screen, so this button is the only way to bring it back.
      onOpenSidebar={isLgUp ? undefined : () => actions.setSidebarOpen(true)}
      dockTab={onChat ? chrome.dockTab : 'none'}
      onToggleDock={onChat ? () => actions.invokeDockToggle() : undefined}
      title={onChat ? chatTitle : sectionKey ? t(sectionKey) : null}
      project={chatProject}
      // Section pages carry their own title: no title pill outside the chat.
      hideTitle={!onChat}
      onTitleChange={
        onChat && chatTitle !== null ? (next) => void actions.handleRenameConversation(actions.currentId, next) : undefined
      }
    />
  )

  return (
    <AppShell
      sidebar={
        <Sidebar
          currentId={actions.currentId}
          items={actions.threads}
          onRefresh={actions.refreshThreads}
          onSelectConversation={(id) => {
            actions.handleSelectConversation(id)
            // The drawer covers the content on narrow windows: close it after choosing.
            if (!isLgUp) actions.closeSidebar()
          }}
          onDeleteConversation={actions.handleDeleteConversation}
          onRenameConversation={actions.handleRenameConversation}
          onToggleFavorite={actions.handleToggleFavorite}
          activeSection={actions.activeSection}
          isCollapsed={sidebarCollapsed}
          onToggleCollapse={actions.toggleSidebar}
          exporter={exporter}
        />
      }
      header={chrome.header ?? defaultHeader}
      dock={chrome.dock}
      isDockOpen={chrome.dockOpen}
      isSidebarOpen={sidebarOpen}
      onCloseSidebar={actions.closeSidebar}
      onCloseDock={() => {
        actions.setDockOpen(false)
        actions.invokeDockClose()
      }}
    >
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {/* Windows only, and only when Git Bash is missing: a dismissable hint, chat keeps working. */}
        <GitBashNotice />
        {/* Only when a newer signed version exists; installs nothing without a click. */}
        <UpdateNotice />
        {children}
        <VersionTag />
      </div>
    </AppShell>
  )
}

/** App frame with the conversation sidebar; wraps every route. Needs `DataProvider` above it. */
export function MainShell({ children }: { children: ReactNode }) {
  return (
    <ShellProvider>
      <MainShellInner>{children}</MainShellInner>
    </ShellProvider>
  )
}
