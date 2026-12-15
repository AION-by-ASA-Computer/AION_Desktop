/**
 * Window frame shared by every screen: chat-ui's `AppShell` with a minimal sidebar (new chat,
 * provider keys, diagnostics) and a header with the language and theme controls.
 *
 * Role: phase 0 stand-in for `ThreadSidebar`, which needs the conversation list API and arrives
 * in phase 1. Used by `App` around each routed screen.
 */
import type { ReactNode } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { Bug, KeyRound, MessageSquarePlus } from 'lucide-react'
import { AppShell } from '@/components/layout/AppShell'
import { ThemeToggle } from '@/components/theme/ThemeToggle'
import { cn } from '@/lib/cn'
import { getLocale, setLocale, type Locale } from '@/lib/i18n/i18n-store'
import { useT } from '@/lib/i18n/use-t'
import { useDesktopT } from '../i18n/desktop'

interface DesktopShellProps {
  children: ReactNode
  /** Called when "New chat" is clicked; the chat page passes its reset, other screens omit it. */
  onNewChat?: () => void
}

/** Languages the Desktop UI offers (chat-ui itself also ships es/fr/de). */
const LANGUAGES: ReadonlyArray<{ code: Locale; label: string }> = [
  { code: 'it', label: 'Italiano' },
  { code: 'en', label: 'English' },
]

/** Sidebar link, highlighted when its route is the current one. */
function NavLink({ href, icon, label }: { href: string; icon: ReactNode; label: string }) {
  const active = usePathname() === href
  return (
    <Link
      href={href}
      className={cn(
        'focus-ring flex items-center gap-2 rounded-xl px-3 py-2 text-sm transition-colors',
        active ? 'bg-primary/10 font-medium text-primary' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
      )}
    >
      {icon}
      {label}
    </Link>
  )
}

/** Frame with sidebar and header around one screen. */
export function DesktopShell({ children, onNewChat }: DesktopShellProps) {
  const t = useDesktopT()
  useT() // re-render on language change (chat-ui keys are not used here, the store is)
  const locale = getLocale()

  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3">
      <Link
        href="/"
        onClick={onNewChat}
        className="focus-ring mb-2 flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
      >
        <MessageSquarePlus className="size-4" aria-hidden />
        {t('desktop.nav.newChat')}
      </Link>
      <div className="mt-auto flex flex-col gap-1">
        <NavLink href="/settings/providers" icon={<KeyRound className="size-4" aria-hidden />} label={t('desktop.nav.providers')} />
        <NavLink href="/debug" icon={<Bug className="size-4" aria-hidden />} label={t('desktop.nav.debug')} />
      </div>
    </nav>
  )

  const header = (
    <header className="flex items-center justify-between px-4 py-2">
      <span className="text-sm font-semibold tracking-tight">AION</span>
      <div className="flex items-center gap-2">
        <select
          aria-label={t('desktop.nav.language')}
          value={locale}
          onChange={(e) => setLocale(e.target.value as Locale)}
          className="focus-ring rounded-md border border-border bg-muted/40 px-2 py-1 text-xs"
        >
          {LANGUAGES.map((l) => (
            <option key={l.code} value={l.code}>
              {l.label}
            </option>
          ))}
        </select>
        <ThemeToggle />
      </div>
    </header>
  )

  return (
    <AppShell sidebar={sidebar} header={header}>
      {children}
    </AppShell>
  )
}
