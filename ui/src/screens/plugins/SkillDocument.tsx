/**
 * Reading view of one skill: its title, "when it is used" text, full instructions and an outline of their sections.
 *
 * Role: shared by the installed plugin page (`PluginReader.tsx`, skills read with `plugins.readSkill`) and the
 * catalog entry page (`MarketEntryView.tsx`, skills of a staged download read with `plugins.readStagedSkill`), so a
 * skill reads the same before and after installing. The caller passes how to load the text and what to show in
 * the details column (agents, plugin, source). Text and raw `SKILL.md` views are switched in the top bar; the
 * outline lists the `##` sections and jumps to them. The skill text is untrusted and goes through `SkillMarkdown`.
 */
import { Loader2 } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

import type { SkillContent, SkillSummary } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { pluginErrorText } from './plugin-form'
import { bodyWithoutTitle } from './plugin-tree'
import { Bar, barBtn, PAGE, ReaderColumns, SideBlock } from './reader-parts'
import { skillOutline } from './skill-outline'
import { SkillMarkdown } from './SkillMarkdown'

/** Result of loading the skill, tagged with the request it answers so a stale answer is never shown. */
type Loaded = { key: string; content: SkillContent } | { key: string; error: string }

/** Text / Source switch of the top bar. */
function ViewSwitch({ raw, onChange }: { raw: boolean; onChange: (raw: boolean) => void }) {
  const t = useT()
  return (
    <div role="group" aria-label={t('desktop.plugins.viewLabel')} className="flex shrink-0 rounded-[10px] border border-border bg-background p-0.5">
      {([false, true] as const).map((mode) => (
        <button
          key={String(mode)}
          type="button"
          aria-pressed={raw === mode}
          onClick={() => onChange(mode)}
          className={cn('focus-ring h-7 cursor-pointer rounded-lg px-3 text-[13px] font-medium transition-colors', raw === mode ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground')}
        >
          {mode ? t('desktop.plugins.viewSource') : t('desktop.plugins.viewText')}
        </button>
      ))}
    </div>
  )
}

/** Scrolls to a heading of the text, smoothly unless the user asked for reduced motion. */
function jumpTo(id: string) {
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  document.getElementById(id)?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' })
}

/**
 * @param skill summary known before loading (title and description are shown at once)
 * @param loadKey changes whenever the text must be read again (another skill, an edit, a retry from outside)
 * @param load reads the full skill; its errors are shown with a retry button
 * @param crumbs breadcrumb after "Plugins" (the plugin or catalog entry, then the skill)
 * @param details content of the "Details" block (`Fact` rows)
 * @param actions extra buttons of the top bar (edit, delete), after the Text/Source switch
 */
export function SkillDocument({
  skill,
  loadKey,
  load,
  onBack,
  crumbs,
  details,
  actions,
}: {
  skill: SkillSummary
  loadKey: string
  load: () => Promise<SkillContent>
  onBack: () => void
  crumbs: ReactNode
  details: ReactNode
  actions?: ReactNode
}) {
  const t = useT()
  const [raw, setRaw] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const key = `${loadKey}/${attempt}`

  useEffect(() => {
    let cancelled = false
    load()
      .then((content) => !cancelled && setLoaded({ key, content }))
      .catch((err: unknown) => !cancelled && setLoaded({ key, error: pluginErrorText(err, t) }))
    return () => {
      cancelled = true
    }
    // `load` is a new function at every render of the caller; `key` says when it must run again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, t])

  const current = loaded && loaded.key === key ? loaded : null
  const content = current && 'content' in current ? current.content : null
  const title = content?.title ?? skill.title
  const description = content?.description ?? skill.description
  const body = content ? bodyWithoutTitle(content.body) : ''
  // One prefix per skill, so anchors never collide with another page's headings.
  const anchorPrefix = `skill-${skill.name}`
  const outline = useMemo(() => skillOutline(body, anchorPrefix), [body, anchorPrefix])

  return (
    <>
      <Bar
        onBack={onBack}
        actions={
          <>
            <ViewSwitch raw={raw} onChange={setRaw} />
            {actions}
          </>
        }
      >
        {crumbs}
      </Bar>
      <div className={cn(PAGE, 'pb-20 pt-9 @max-[720px]:pt-6')}>
        <header className="max-w-[72ch]">
          <h1 className="text-balance text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] @max-[720px]:text-[23px]">{title}</h1>
          {description ? <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">{description}</p> : null}
        </header>
        <ReaderColumns
          asideFirst
          aside={
            <>
              <SideBlock title={t('desktop.plugins.detailsTitle')}>{details}</SideBlock>
              {!raw && outline.length >= 2 ? (
                // Only on a wide page: on a narrow one the outline would push the text a screen down.
                <div className="hidden @[960px]:block">
                  <SideBlock title={t('desktop.plugins.outlineTitle')}>
                    <nav aria-label={t('desktop.plugins.outlineTitle')}>
                      <ol className="space-y-0.5 text-[13px]">
                        {outline.map((item) => (
                          <li key={item.id}>
                            <button
                              type="button"
                              onClick={() => jumpTo(item.id)}
                              className="focus-ring -mx-2 w-[calc(100%+1rem)] cursor-pointer rounded-lg px-2 py-1 text-left leading-snug text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                            >
                              {item.text}
                            </button>
                          </li>
                        ))}
                      </ol>
                    </nav>
                  </SideBlock>
                </div>
              ) : null}
            </>
          }
          main={
            <div className="max-w-[72ch] border-t border-border pt-7">
              {current === null ? (
                <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {t('desktop.plugins.skillLoading')}
                </p>
              ) : 'error' in current ? (
                <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive">
                  <span>{t('desktop.plugins.skillError', { error: current.error })}</span>
                  <button type="button" onClick={() => setAttempt((n) => n + 1)} className={barBtn}>
                    {t('desktop.plugins.retry')}
                  </button>
                </div>
              ) : raw ? (
                <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-border bg-muted/60 px-[18px] py-4 font-mono text-[12.5px] leading-relaxed">{current.content.source}</pre>
              ) : (
                <SkillMarkdown text={body} anchorPrefix={anchorPrefix} />
              )}
            </div>
          }
        />
      </div>
    </>
  )
}
