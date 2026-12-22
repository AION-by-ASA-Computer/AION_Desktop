/**
 * Building blocks shared by the detail pages of the Plugins screen: the installed plugin page and its skill
 * reader (`PluginReader.tsx`), and the catalog entry page with its skill preview (`MarketEntryView.tsx`).
 *
 * Role: one layout for every detail page so they read as one product: a sticky breadcrumb bar, a wide main
 * column with titled sections, and a "Details" column on the right that drops under the header when the page
 * is narrow (`@container` rules follow the Plugins page width, not the window). Presentational only.
 */
import { ArrowLeft, ChevronRight, FileText } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

import type { AgentProfile, SkillSummary } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** Outline button of the top bar (32px high). */
export const barBtn =
  'focus-ring inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-border bg-background px-2.5 text-[13px] font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50'

/** Primary button of a form inside a detail page. */
export const saveBtn =
  'focus-ring inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[10px] bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50'

/** Horizontal frame of every detail page: same width and gutters as the gallery. */
export const PAGE = 'mx-auto w-full max-w-[1180px] px-8 @max-[720px]:px-4'

/** Background colours of the initials chips (decorative: the name always follows). */
const CHIP_COLORS = ['bg-red-700', 'bg-sky-700', 'bg-emerald-700', 'bg-violet-700', 'bg-amber-700']

/**
 * Sticky top bar: a "Plugins" crumb that goes back to the gallery, the rest of the breadcrumb, then the page's
 * actions. The back crumb is always there: the gallery and a detail page are never side by side.
 * Every detail page mounts its own bar, so the bar also starts the page at its top: without it a skill opened from
 * the bottom of a plugin page would open scrolled to the middle of its text.
 */
export function Bar({ onBack, children, actions }: { onBack: () => void; children: ReactNode; actions?: ReactNode }) {
  const t = useT()
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    // The bar is the page's first element: bring it into view in the scrolling area that holds it (not the window).
    if (el?.parentElement) el.parentElement.closest('.overflow-y-auto')?.scrollTo({ top: 0 })
  }, [])
  return (
    <div
      ref={ref}
      className="sticky top-0 z-10 border-b border-border bg-background/95 backdrop-blur-[6px] supports-[backdrop-filter]:bg-background/80"
    >
      <div className={cn(PAGE, 'flex min-h-[52px] items-center gap-2 py-2 text-[13px]')}>
        <nav aria-label={t('desktop.plugins.breadcrumb')} className="flex min-w-0 flex-1 items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            title={t('desktop.plugins.back')}
            className="focus-ring -ml-1.5 inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-lg px-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden />
            {t('desktop.plugins.galleryCrumb')}
          </button>
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {children}
        </nav>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </div>
    </div>
  )
}

/**
 * Main column plus the "Details" column. On a wide page the details sit on the right and stay in view while the
 * main column scrolls. On a narrow one they go under the content (what the page is about comes first), unless
 * `asideFirst`: the skill reader keeps them above its text, where they would otherwise be lost after a long read.
 */
export function ReaderColumns({ main, aside, asideFirst = false }: { main: ReactNode; aside: ReactNode; asideFirst?: boolean }) {
  return (
    <div className="mt-8 grid gap-x-12 gap-y-10 @[960px]:grid-cols-[minmax(0,1fr)_272px]">
      <aside className={cn('min-w-0', asideFirst ? '@[960px]:order-last' : 'order-last @max-[959px]:border-t @max-[959px]:border-border @max-[959px]:pt-8')}>
        <div className="@[960px]:sticky @[960px]:top-[76px]">{aside}</div>
      </aside>
      <div className="min-w-0">{main}</div>
    </div>
  )
}

/** A titled section of the main column: heading, optional count and one line of explanation. */
export function ReaderSection({ title, count, lead, children }: { title: string; count?: number; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <div className="mb-3">
        <h2 className="flex items-baseline gap-2 text-[15px] font-semibold tracking-[-0.01em]">
          {title}
          {count !== undefined ? <span className="text-[13px] font-normal tabular-nums text-muted-foreground">{count}</span> : null}
        </h2>
        {lead ? <p className="mt-1 max-w-[72ch] text-[13px] text-muted-foreground">{lead}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** A block of the details column: small heading, then label/value rows (`Fact`) or free content. */
export function SideBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border pt-4 first:border-t-0 first:pt-0 [&+&]:mt-5">
      <h2 className="mb-3 text-[13px] font-semibold">{title}</h2>
      {children}
    </section>
  )
}

/** Label/value rows of a details block. */
export function Facts({ children }: { children: ReactNode }) {
  return <dl className="space-y-3 text-[13px]">{children}</dl>
}

/** One label/value row: the label above its value, so long values (repositories, agent lists) wrap cleanly. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 flex min-w-0 flex-wrap gap-x-3 gap-y-1.5 break-words">{children}</dd>
    </div>
  )
}

/** Agents that use something, as small chips; "No agent" when none does. */
export function AgentChips({ agents }: { agents: AgentProfile[] }) {
  const t = useT()
  if (agents.length === 0) return <span className="text-muted-foreground">{t('desktop.plugins.noAgents')}</span>
  return (
    <>
      {agents.map((a) => (
        <span key={a.slug} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden
            className={cn(
              'flex h-[18px] w-[18px] items-center justify-center rounded-full text-[8px] font-bold uppercase text-white',
              CHIP_COLORS[[...a.slug].reduce((n, c) => n + c.charCodeAt(0), 0) % CHIP_COLORS.length],
            )}
          >
            {a.name.slice(0, 2)}
          </span>
          {a.name}
        </span>
      ))}
    </>
  )
}

/**
 * The skills of a plugin as one list: each row shows the title, its "when it is used" text on up to two lines
 * and the technical name, and opens the skill reader. Two lines of description (not one truncated line) because
 * the description is what tells skills apart.
 */
export function SkillList({ skills, onOpen }: { skills: SkillSummary[]; onOpen: (name: string) => void }) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
      {skills.map((s) => (
        <li key={s.name}>
          <button
            type="button"
            onClick={() => onOpen(s.name)}
            className="focus-ring group flex w-full cursor-pointer items-start gap-3 px-4 py-3.5 text-left transition-colors hover:bg-foreground/[0.035]"
          >
            <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="flex min-w-0 items-baseline gap-2">
                <span className="truncate text-[13.5px] font-semibold">{s.title}</span>
                {s.title !== s.name ? <code className="truncate font-mono text-[11.5px] text-muted-foreground">{s.name}</code> : null}
              </span>
              {s.description ? <span className="mt-1 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">{s.description}</span> : null}
            </span>
            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:translate-x-0.5" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}
