/**
 * Desktop version of chat-ui's `MainShell` (`vendor/.../components/layout/MainShell.tsx`): the
 * window frame of the chat and of every screen that keeps the conversation list on the left.
 *
 * Role: the vendor `ThreadSidebar` has its navigation entries hard-coded and offers no slot for
 * extra buttons, and the vendor must not be edited. This component reproduces `MainShell`
 * (same `ShellProvider`, same `AppShell`, same `ThreadSidebar` props) and wraps the sidebar in a
 * container that adds our own navigation bar ({@link DesktopNavBar}) below it. Every Desktop-only
 * entry point (Models, and later Settings, Fine-tuning...) is added to `DESKTOP_NAV` below.
 *
 * Maintenance: this is a copy of ~100 vendor lines. When `MainShell` changes upstream (after a
 * submodule bump) compare it with this file and port what matters. Deliberately left out:
 * `TuningsDeepLink` (it redirects `?tunings=` links of the web app to a settings tab that does
 * not exist on the desktop).
 *
 * Used by: `App.tsx` for `/c/:id` and `/models`.
 */
import { useEffect, type ReactNode } from 'react'
import { Cpu, type LucideIcon } from 'lucide-react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { AppShell } from '@/components/layout/AppShell'
import { ThreadSidebar } from '@/components/layout/ThreadSidebar'
import { VersionTag } from '@/components/layout/VersionTag'
import { useStoredToken, useStoredUserId } from '@/lib/auth/use-stored-auth'
import { cn } from '@/lib/cn'
import { useIsLgUp } from '@/lib/hooks/use-breakpoint'
import { loadRuntimeSettings } from '@/lib/runtime/runtime-settings-store'
import { ShellProvider, useShellActions, useShellChrome, useSidebarOpen } from '@/lib/shell/shell-context'
import { useDesktopT } from '../i18n/desktop'

/** One Desktop-only entry of the navigation bar. */
interface DesktopNavItem {
  /** Route opened by the button; it must be handled by `App.tsx`. */
  href: string
  icon: LucideIcon
  /** Key of the label in `src/i18n/{it,en}.json`. */
  labelKey: string
}

/** Entries shown under the conversation list. To add a button, add a line here and a route in App. */
const DESKTOP_NAV: ReadonlyArray<DesktopNavItem> = [
  { href: '/models', icon: Cpu, labelKey: 'desktop.nav.models' },
]

/**
 * Navigation bar added by AION Desktop at the bottom of the sidebar.
 *
 * @param collapsed true when the sidebar is the narrow icon rail: only icons are rendered then
 */
function DesktopNavBar({ collapsed }: { collapsed: boolean }) {
  const t = useDesktopT()
  const pathname = usePathname()
  return (
    <nav
      aria-label={t('desktop.nav.desktopSection')}
      className={cn(
        'flex shrink-0 border-t border-sidebar-border/45',
        collapsed ? 'flex-col items-center gap-1.5 py-3' : 'flex-col gap-1 px-2.5 py-2.5',
      )}
    >
      {DESKTOP_NAV.map((item) => {
        const Icon = item.icon
        const label = t(item.labelKey)
        // A section stays highlighted on its sub-routes (e.g. `/models/local`).
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`)
        return (
          <Link
            key={item.href}
            href={item.href}
            title={label}
            aria-label={label}
            aria-current={active ? 'page' : undefined}
            // Same look as the vendor's own navigation rows (ThreadSidebar `navItems`), so the
            // added buttons do not look foreign.
            className={cn(
              'focus-ring transition-all duration-200',
              collapsed
                ? 'inline-flex h-9 w-9 items-center justify-center rounded-xl'
                : 'group flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium',
              active
                ? 'border border-primary/15 bg-primary/10 text-primary dark:border-white/10 dark:bg-white/10 dark:text-foreground'
                : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {collapsed ? null : <span className="truncate">{label}</span>}
          </Link>
        )
      })}
    </nav>
  )
}

/**
 * Loads the per-user runtime settings once the stored identity is known (vendor `MainShell`
 * does the same). Renders nothing. The local backend has no such endpoint yet, so the store
 * keeps its defaults.
 */
function RuntimeSettingsLoader() {
  const userId = useStoredUserId()
  const token = useStoredToken()
  useEffect(() => {
    void loadRuntimeSettings(userId, token)
  }, [userId, token])
  return null
}

/** The shell proper; must sit inside `ShellProvider` because it reads the shell context. */
function DesktopMainShellInner({ children }: { children: ReactNode }) {
  const actions = useShellActions()
  const chrome = useShellChrome()
  const sidebarOpen = useSidebarOpen()
  const isLgUp = useIsLgUp()

  // Restore the open/closed state of the sidebar saved by the last session; on first run it is
  // open on wide windows (same bootstrap as the vendor, same localStorage key).
  useEffect(() => {
    try {
      const v = localStorage.getItem('aion-chat-sidebar-open')
      if (v === '1') actions.setSidebarOpen(true)
      else if (v === '0') actions.setSidebarOpen(false)
      else if (window.matchMedia('(min-width: 1024px)').matches) actions.setSidebarOpen(true)
    } catch {
      /* localStorage unavailable: keep the default */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- bootstrap once, as the vendor does
  }, [])

  // On narrow windows the sidebar is a drawer, not a rail: only wide windows can be "collapsed".
  const sidebarCollapsed = !sidebarOpen && isLgUp

  return (
    <AppShell
      sidebar={
        // `ThreadSidebar` fills the available height; our bar takes its own height at the bottom.
        <div className="flex h-full min-h-0 flex-col">
          <div className="min-h-0 flex-1">
            <ThreadSidebar
              currentId={actions.currentId}
              userId={actions.userId}
              items={actions.threads}
              onRefresh={actions.refreshThreads}
              onSelectConversation={(id) => {
                actions.handleSelectConversation(id)
                if (!isLgUp) actions.closeSidebar()
              }}
              onDeleteConversation={actions.handleDeleteConversation}
              onRenameConversation={actions.handleRenameConversation}
              onToggleFavorite={actions.handleToggleFavorite}
              activeSection={actions.activeSection}
              isCollapsed={sidebarCollapsed}
              onToggleCollapse={actions.toggleSidebar}
            />
          </div>
          <DesktopNavBar collapsed={sidebarCollapsed} />
        </div>
      }
      header={chrome.header}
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
        {children}
        <VersionTag />
      </div>
    </AppShell>
  )
}

/** Window frame with the conversation sidebar plus the Desktop navigation bar. */
export function DesktopMainShell({ children }: { children: ReactNode }) {
  return (
    <ShellProvider>
      <RuntimeSettingsLoader />
      <DesktopMainShellInner>{children}</DesktopMainShellInner>
    </ShellProvider>
  )
}
