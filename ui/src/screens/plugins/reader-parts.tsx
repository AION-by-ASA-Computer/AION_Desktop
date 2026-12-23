/**
 * Building blocks shared by the detail pages of the Plugins screen: the installed plugin page and its skill
 * reader (`PluginReader.tsx`), and the catalog entry page with its skill preview (`MarketEntryView.tsx`).
 *
 * Role: one layout for every detail page, in the same language as the gallery: a sticky breadcrumb bar, a panel at
 * the top with the logo, what it is and the one thing to decide (`Hero`), then titled sections as wide as the page
 * made of borderless tinted surfaces (`plugins.css`, `pl-*`). Only the skill text keeps a side column, for its
 * outline (`ReaderColumns`). `@container` rules follow the Plugins page width, not the window. Presentational only.
 */
import { ArrowLeft, BadgeCheck, ChevronRight } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

import type { SkillSummary } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** Ordinary button of the detail pages. Add `sq` for an icon alone, `del` for an action that removes something. */
export const barBtn = 'pl-btn'

/** The main button of a form or of a page. */
export const saveBtn = 'pl-btn pri'

/** Horizontal frame of every page below the gallery: same width and gutters as the gallery. */
export const PAGE = 'mx-auto w-full max-w-[1140px] px-8 @max-[820px]:px-5'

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
 * The panel that opens a detail page: logo, name, where it comes from, what it does and, below, `children` (who uses
 * it, or the button to install it). The logo is there twice, the second time large and cropped by the corner, as in
 * the boxes of the gallery that lead here.
 *
 * @param glyph the logo tile, size `xl`
 * @param verified shows the "verified by AION" mark next to the name
 */
export function Hero({ glyph, title, verified = false, byline, lead, children }: { glyph: ReactNode; title: string; verified?: boolean; byline?: ReactNode; lead?: string; children?: ReactNode }) {
  const t = useT()
  return (
    <header className="pl-hero">
      <span aria-hidden className="pl-ghost">
        {glyph}
      </span>
      <div className="flex items-start gap-5 @max-[600px]:flex-col @max-[600px]:gap-4">
        {glyph}
        <div className="min-w-0 max-w-[68ch] flex-1">
          <h1 className="text-balance text-[28px] font-bold leading-[1.15] tracking-[-0.025em] [overflow-wrap:anywhere]">
            {title}
            {verified ? <BadgeCheck className="ml-2 inline h-5 w-5 align-[-2px] text-primary" aria-label={t('desktop.plugins.verifiedBadge')} /> : null}
          </h1>
          {byline ? <p className="mt-1 text-[13px] text-muted-foreground">{byline}</p> : null}
          {lead ? <p className="mt-3 text-pretty text-[15px] leading-relaxed text-foreground/80">{lead}</p> : null}
        </div>
      </div>
      {children ? <div className="mt-7">{children}</div> : null}
    </header>
  )
}

/**
 * Text of a skill plus a side column (details and outline) that stays in view while the text scrolls. On a narrow
 * page the column goes above the text, where it would otherwise be lost after a long read.
 */
export function ReaderColumns({ main, aside }: { main: ReactNode; aside: ReactNode }) {
  return (
    <div className="mt-10 grid gap-x-14 gap-y-9 @[960px]:grid-cols-[minmax(0,1fr)_260px]">
      <aside className="min-w-0 @[960px]:order-last">
        <div className="@[960px]:sticky @[960px]:top-[76px]">{aside}</div>
      </aside>
      <div className="min-w-0">{main}</div>
    </div>
  )
}

/** A titled section of a page: heading, optional count and one line of explanation. */
export function ReaderSection({ title, count, lead, children }: { title: string; count?: number; lead?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-11 first:mt-0">
      <div className="mb-4">
        <h2 className="flex items-baseline gap-2 text-[18px] font-semibold tracking-[-0.015em]">
          {title}
          {count !== undefined ? <span className="text-[14px] font-normal tabular-nums text-muted-foreground">{count}</span> : null}
        </h2>
        {lead ? <p className="mt-1 max-w-[72ch] text-[13.5px] text-muted-foreground">{lead}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** A block of the details column: small heading, then label/value rows (`Fact`) or free content. */
export function SideBlock({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-7 first:mt-0">
      <h2 className="mb-3 text-[13px] font-semibold">{title}</h2>
      {children}
    </section>
  )
}

/** Label/value pairs: one under the other in a side column, or side by side (`across`) at the foot of a page. */
export function Facts({ children, across = false }: { children: ReactNode; across?: boolean }) {
  return <dl className={across ? 'grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-x-8 gap-y-5 text-[13px]' : 'space-y-3 text-[13px]'}>{children}</dl>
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

/**
 * The skills of a plugin: one box each, which opens the skill. The description gets three lines because it is what
 * tells skills apart. A single skill takes the whole width.
 */
export function SkillList({ skills, onOpen }: { skills: SkillSummary[]; onOpen: (name: string) => void }) {
  return (
    <ul className="pl-tiles">
      {skills.map((s) => (
        <li key={s.name} className="pl-skill">
          <button type="button" onClick={() => onOpen(s.name)} className="pl-hit group flex w-full items-start gap-3 text-left">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold tracking-[-0.01em]">{s.title}</span>
              {s.description ? <span className="mt-1.5 line-clamp-3 block max-w-[80ch] text-[13px] leading-normal text-muted-foreground">{s.description}</span> : null}
            </span>
            <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out group-hover:translate-x-0.5" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}
