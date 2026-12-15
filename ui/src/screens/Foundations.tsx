/**
 * Foundations check page (temporary, removed when the shell lands in Phase 3).
 *
 * Role: exercises everything Phase 1 ported — design tokens in light/dark, the theme and language
 * stores, `useT`, the router `Link`/hooks — so the result can be compared with the baseline of the
 * previous UI before any real screen exists.
 */
import { useChatTheme } from '@/lib/theme/chat-theme'
import { cn } from '@/lib/cn'
import { setLocale, getLocale } from '@/i18n/i18n-store'
import { LOCALE_OPTIONS } from '@/i18n/locale-options'
import { useT } from '@/i18n/use-t'
import { Link, usePathname } from '@/router'

/** Tailwind classes of the semantic color utilities generated from the tokens. */
const SWATCHES = [
  'bg-background text-foreground',
  'bg-card text-card-foreground',
  'bg-primary text-primary-foreground',
  'bg-secondary text-secondary-foreground',
  'bg-muted text-muted-foreground',
  'bg-accent text-accent-foreground',
  'bg-destructive text-destructive-foreground',
  'bg-sidebar text-sidebar-foreground',
]

export default function Foundations() {
  const t = useT()
  const [theme, setTheme] = useChatTheme()
  const pathname = usePathname()
  return (
    <main className="min-h-full bg-background p-8 text-foreground">
      <h1 className="text-2xl font-semibold">{t('desktop.nav.models')} · foundations</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        path: {pathname} · theme: {theme} · locale: {getLocale()}
      </p>
      <div className="mt-4 flex gap-2">
        <button className="rounded-md border border-border px-3 py-1 text-sm" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
          theme
        </button>
        {LOCALE_OPTIONS.map((o) => (
          <button
            key={o.code}
            className={cn('rounded-md border border-border px-3 py-1 text-sm', getLocale() === o.code && 'bg-accent')}
            onClick={() => setLocale(o.code)}
          >
            {o.flag} {o.name}
          </button>
        ))}
        <Link href="/debug" className="rounded-md border border-border px-3 py-1 text-sm">
          Link /debug
        </Link>
      </div>
      <div className="mt-6 grid grid-cols-4 gap-3">
        {SWATCHES.map((cls) => (
          <div key={cls} className={cn('rounded-lg border border-border p-4 text-xs', cls)}>
            {cls}
          </div>
        ))}
        <div className="rounded-lg bg-gradient-to-r from-rose-500 to-brand-end p-4 text-xs text-white">brand CTA</div>
      </div>
    </main>
  )
}
