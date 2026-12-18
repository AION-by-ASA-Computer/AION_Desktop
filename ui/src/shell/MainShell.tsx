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
 * Used by: `App.tsx`, around every route.
 */
import { type ReactNode } from 'react'
import { ChatHeader } from '@/shell/ChatHeader'
import { GitBashNotice } from '@/shell/GitBashNotice'
import { UpdateNotice } from '@/shell/UpdateNotice'
import { AppShell } from '@/shell/AppShell'
import { ShellProvider } from '@/shell/ShellProvider'
import { VersionTag } from '@/shell/VersionTag'
import { Sidebar } from '@/shell/Sidebar/Sidebar'
import { useShellActions, useShellChrome, useSidebarOpen } from '@/shell/shell-context'
import { useT } from '@/i18n/use-t'
import { useIsLgUp } from '@/lib/hooks/use-breakpoint'
import type { ShellSection } from '@/shell/use-conversation-threads'

/** Header title key per non-chat section (the chat shows the conversation title instead). */
const SECTION_TITLE_KEY: Partial<Record<ShellSection, string>> = {
  models: 'desktop.nav.models',
  profiles: 'desktop.nav.agents',
  settings: 'sidebar.settings',
}

/** The shell proper; reads the shell context, so it must sit inside `ShellProvider`. */
function MainShellInner({ children }: { children: ReactNode }) {
  const actions = useShellActions()
  const chrome = useShellChrome()
  const sidebarOpen = useSidebarOpen()
  const isLgUp = useIsLgUp()
  const t = useT()

  // Below lg the sidebar is a drawer, not a rail: only wide windows can be "collapsed".
  const sidebarCollapsed = !sidebarOpen && isLgUp

  const onChat = actions.activeSection === 'chat'
  const chatTitle = actions.threads.find((c) => c.id === actions.currentId)?.title ?? null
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
