/**
 * Detail page of a catalog entry, before it is installed: what the plugin contains and whether it works in AION.
 *
 * Role: opened from a tile of the Marketplace section. The catalog only has a name and a description, so on open
 * the page asks the shell to download and inspect the plugin (`plugins.marketInspect`, the same staging an
 * install uses, at the catalog's exact commit). With the result it shows a compatibility verdict
 * (`compatibility.ts`), the skills (each readable in `SkillDocument`, from the staged copy), the MCP servers with
 * their exact command or URL, and the source. "Install" opens the usual preview dialog on the same staged copy
 * (agents, warnings), so nothing is downloaded twice and nothing is installed without the user's OK. Leaving the
 * page without installing discards the staged copy. Used by: `PluginsPage.tsx`.
 */
import { Ban, ChevronRight, CircleCheck, Download, Globe, KeyRound, Loader2, PackageX, Terminal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { primaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { AgentProfile, ImportPreview, McpServerInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { compatibilityOf, programName, type Verdict } from './compatibility'
import { ImportPluginDialog } from './ImportPluginDialog'
import { DEFAULT_MARKETPLACE_REPO, entryTitle, isInstallable, marketLabel, shortCommit, type MarketEntry } from './market-catalog'
import { pluginErrorText, unsupportedReasonKey } from './plugin-form'
import { EntryGlyph } from './PluginGlyph'
import { Bar, barBtn, Fact, Facts, PAGE, ReaderColumns, ReaderSection, SideBlock, SkillList } from './reader-parts'
import { SkillDocument } from './SkillDocument'

/** State of the download-and-inspect step. */
type Inspection = { status: 'loading' } | { status: 'ready'; preview: ImportPreview } | { status: 'failed'; error: string }

/** Icon and tone of each verdict: green when it works, amber when the user has something to do, red when it cannot work. */
const VERDICT_LOOK: Record<Verdict, { icon: typeof CircleCheck; tone: string }> = {
  ready: { icon: CircleCheck, tone: 'border-emerald-500/30 bg-emerald-500/[0.07] [&_svg.verdict]:text-emerald-600 dark:[&_svg.verdict]:text-emerald-400' },
  setup: { icon: KeyRound, tone: 'border-sky-500/30 bg-sky-500/[0.07] [&_svg.verdict]:text-sky-600 dark:[&_svg.verdict]:text-sky-400' },
  programs: { icon: PackageX, tone: 'border-amber-500/35 bg-amber-500/[0.08] [&_svg.verdict]:text-amber-600 dark:[&_svg.verdict]:text-amber-400' },
  unusable: { icon: Ban, tone: 'border-destructive/35 bg-destructive/[0.07] [&_svg.verdict]:text-destructive' },
}

/** The compatibility verdict: one sentence on whether it works, then the notes that qualify it. */
function VerdictPanel({ preview }: { preview: ImportPreview }) {
  const t = useT()
  const c = compatibilityOf(preview.plugin)
  const look = VERDICT_LOOK[c.verdict]
  const Icon = look.icon
  const hasSkills = preview.plugin.skills.length > 0
  const text =
    c.verdict === 'programs'
      ? t(hasSkills ? 'desktop.plugins.verdict.programsTextSkills' : 'desktop.plugins.verdict.programsText', { names: c.programs.join(', ') })
      : c.verdict === 'setup'
        ? t(c.requiredFields === 1 ? 'desktop.plugins.verdict.setupText_one' : 'desktop.plugins.verdict.setupText_many', { count: c.requiredFields })
        : t(`desktop.plugins.verdict.${c.verdict}Text`)
  // Notes: facts that do not change the verdict but the user should know before installing.
  const notes: string[] = []
  // A missing program outranks setup in the verdict, but the keys will still be asked for.
  if (c.verdict !== 'setup' && c.requiredFields > 0) notes.push(t(c.requiredFields === 1 ? 'desktop.plugins.verdict.noteSetup_one' : 'desktop.plugins.verdict.noteSetup_many', { count: c.requiredFields }))
  if (c.remoteServers > 0) notes.push(t('desktop.plugins.verdict.noteRemote'))
  if (preview.plugin.hasScripts) notes.push(t('desktop.plugins.verdict.noteScripts'))
  if (c.unsupportedServers.length > 0) notes.push(t('desktop.plugins.verdict.noteUnsupported', { names: c.unsupportedServers.join(', ') }))
  if (c.ignored.length > 0) notes.push(t('desktop.plugins.verdict.noteIgnored', { names: c.ignored.join(', ') }))
  return (
    <section aria-label={t('desktop.plugins.verdict.label')} className={cn('rounded-2xl border px-5 py-4', look.tone)}>
      <p className="flex items-center gap-2.5 text-[15px] font-semibold">
        <Icon className="verdict h-5 w-5 shrink-0" aria-hidden />
        {t(`desktop.plugins.verdict.${c.verdict}`)}
      </p>
      <p className="mt-1.5 max-w-[68ch] pl-[30px] text-[13.5px] leading-relaxed text-foreground/80">{text}</p>
      {notes.length > 0 ? (
        <ul className="mt-3 space-y-1 pl-[30px] text-[13px] text-foreground/75">
          {notes.map((n) => (
            <li key={n} className="flex gap-2 before:mt-[0.6em] before:h-1 before:w-1 before:shrink-0 before:rounded-full before:bg-current before:opacity-60">
              {n}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/** The MCP servers of the entry, read-only: what each one runs or calls, and why it may not work here. */
function ServerPreviewList({ servers }: { servers: McpServerInfo[] }) {
  const t = useT()
  return (
    <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
      {servers.map((s) => {
        const Icon = s.transport === 'stdio' ? Terminal : Globe
        return (
          <li key={s.name} className="px-4 py-3.5">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="font-mono text-[13px] font-semibold">{s.name}</span>
              <span className="text-xs text-muted-foreground">{s.transport === 'stdio' ? t('desktop.plugins.mcpLocal') : s.transport === 'http' ? t('desktop.plugins.mcpRemote') : t('desktop.plugins.mcpOther')}</span>
            </p>
            {/* The exact command line or URL: what the user would be trusting by installing. */}
            <code className="mt-1.5 block max-w-full overflow-x-auto whitespace-pre rounded-lg bg-muted/60 px-2.5 py-1.5 font-mono text-[12px]">{s.target}</code>
            {s.unsupported ? (
              <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-200">{t('desktop.plugins.mcpUnsupported', { reason: t(unsupportedReasonKey(s.unsupported)) })}</p>
            ) : s.missing ? (
              <p className="mt-1.5 text-xs text-amber-800 dark:text-amber-200">{t('desktop.plugins.mcpMissingProgram', { program: programName(s.missing), command: s.missing })}</p>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}

/** Placeholder of the verdict while the plugin is downloaded and read. */
function Checking() {
  const t = useT()
  return (
    <p role="status" className="flex items-center gap-2.5 rounded-2xl border border-border bg-card px-5 py-4 text-[13.5px] text-muted-foreground">
      <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
      {t('desktop.plugins.entryChecking')}
    </p>
  )
}

/**
 * @param entry the catalog entry to show
 * @param icon its icon, when the catalog found one
 * @param onInstalled called with the new plugin's id once it is installed (the page then opens it)
 */
export function MarketEntryView({
  entry,
  icon,
  agents,
  onBack,
  onInstalled,
}: {
  entry: MarketEntry
  icon?: string
  agents: AgentProfile[]
  onBack: () => void
  onInstalled: (pluginId: string) => void
}) {
  const t = useT()
  const { plugins } = useData()
  const p = entry.plugin
  const installable = isInstallable(p)
  const [inspection, setInspection] = useState<Inspection>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  /** Skill open in the reader, by name; null shows the entry page. */
  const [skill, setSkill] = useState<string | null>(null)
  /** The install dialog is open. */
  const [confirming, setConfirming] = useState(false)
  /** Staging id to discard when the page goes away, unless it was installed. */
  const staged = useRef<string | null>(null)

  // Download and inspect once per entry (and per retry); an answer for an older request is dropped.
  useEffect(() => {
    if (!installable) return
    let cancelled = false
    plugins
      .marketInspect(entry.marketplace, p.name)
      .then((preview) => {
        if (cancelled) {
          void plugins.importDiscard(preview.stagingId).catch(() => undefined)
          return
        }
        staged.current = preview.stagingId
        setInspection({ status: 'ready', preview })
      })
      .catch((err: unknown) => !cancelled && setInspection({ status: 'failed', error: pluginErrorText(err, t) }))
    return () => {
      cancelled = true
    }
  }, [plugins, entry.marketplace, p.name, installable, attempt, t])

  // Leaving the page drops the staged copy (the shell also cleans leftovers at startup).
  useEffect(
    () => () => {
      if (staged.current) void plugins.importDiscard(staged.current).catch(() => undefined)
    },
    [plugins],
  )

  const retry = useCallback(() => {
    setInspection({ status: 'loading' })
    setAttempt((n) => n + 1)
  }, [])

  const title = entryTitle(p)
  const preview = inspection.status === 'ready' ? inspection.preview : null
  // Nothing of it would work here: installing it would only add an empty card.
  const unusable = preview !== null && compatibilityOf(preview.plugin).verdict === 'unusable'
  const category = p.category ? p.category.charAt(0).toUpperCase() + p.category.slice(1) : undefined
  const byline = [p.author, category].filter(Boolean).join(' · ')
  const source = p.source.kind === 'github' ? p.source : null

  const crumbEntry = (
    <button type="button" onClick={() => setSkill(null)} className="focus-ring max-w-[40%] shrink-0 cursor-pointer truncate rounded text-muted-foreground hover:text-foreground">
      {title}
    </button>
  )

  // A skill of the staged copy, read before installing.
  const openSkill = preview && skill ? preview.plugin.skills.find((s) => s.name === skill) : undefined
  if (preview && openSkill) {
    return (
      <SkillDocument
        skill={openSkill}
        loadKey={`${preview.stagingId}/${openSkill.name}`}
        load={() => plugins.readStagedSkill(preview.stagingId, openSkill.name)}
        onBack={onBack}
        crumbs={
          <>
            {crumbEntry}
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <span aria-current="page" className="truncate font-semibold">
              {openSkill.title}
            </span>
          </>
        }
        details={
          <Facts>
            <Fact label={t('desktop.plugins.pluginLabel')}>
              <button type="button" onClick={() => setSkill(null)} className="focus-ring cursor-pointer rounded text-left underline decoration-foreground/25 underline-offset-[3px] hover:decoration-foreground">
                {title}
              </button>
            </Fact>
            <Fact label={t('desktop.plugins.skillName')}>
              <code className="font-mono text-[12.5px]">{openSkill.name}</code>
            </Fact>
            <Fact label={t('desktop.plugins.entryStatus')}>
              <span className="text-muted-foreground">{t('desktop.plugins.entryNotInstalled')}</span>
            </Fact>
          </Facts>
        }
      />
    )
  }

  const installButton: ReactNode = installable ? (
    <button type="button" onClick={() => setConfirming(true)} disabled={!preview || unusable} title={unusable ? t('desktop.plugins.verdict.unusable') : undefined} className={cn(primaryBtn, 'focus-ring h-8')}>
      {inspection.status === 'loading' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Download className="h-3.5 w-3.5" aria-hidden />}
      {t('desktop.plugins.marketInstall')}
    </button>
  ) : null

  return (
    <>
      <Bar onBack={onBack} actions={installButton}>
        <span aria-current="page" className="truncate font-semibold">
          {title}
        </span>
      </Bar>
      <div className={cn(PAGE, 'pb-20 pt-9 @max-[720px]:pt-6')}>
        <header className="flex items-start gap-5 @max-[720px]:gap-4">
          <EntryGlyph name={p.name} icon={icon} size="lg" />
          <div className="min-w-0 max-w-[72ch]">
            <h1 className="text-balance text-[28px] font-semibold leading-[1.15] tracking-[-0.02em] @max-[720px]:text-[23px]">{title}</h1>
            {byline ? <p className="mt-1.5 text-[13px] text-muted-foreground">{byline}</p> : null}
            <p className="mt-3 text-pretty text-[15px] leading-relaxed text-muted-foreground">{p.description}</p>
          </div>
        </header>

        <ReaderColumns
          aside={
            <SideBlock title={t('desktop.plugins.detailsTitle')}>
              <Facts>
                <Fact label={t('desktop.plugins.entryCatalog')}>{marketLabel(entry.marketplace, undefined, t)}</Fact>
                {p.version ? (
                  <Fact label={t('desktop.plugins.entryVersion')}>
                    <span className="tabular-nums">{p.version}</span>
                  </Fact>
                ) : null}
                {source ? (
                  <Fact label={t('desktop.plugins.sourceLabel')}>
                    {source.repo === DEFAULT_MARKETPLACE_REPO ? (
                      <span>{marketLabel(entry.marketplace, undefined, t)}</span>
                    ) : (
                      <span className="min-w-0 break-all font-mono text-[12px]">
                        {source.repo}
                        {source.path ? `/${source.path}` : ''}
                      </span>
                    )}
                    {source.commit ? <span className="font-mono text-[12px] text-muted-foreground">@ {shortCommit(source.commit)}</span> : null}
                  </Fact>
                ) : null}
                {p.homepage ? (
                  <Fact label={t('desktop.plugins.entryHomepage')}>
                    {/* Shown, not linked: nothing in the webview navigates away from the app. */}
                    <span className="min-w-0 break-all text-[12.5px]" title={p.homepage}>
                      {p.homepage.replace(/^https:\/\//, '').replace(/\/$/, '')}
                    </span>
                  </Fact>
                ) : null}
              </Facts>
              <p className="mt-4 text-xs leading-relaxed text-muted-foreground">{t('desktop.plugins.entryTrust')}</p>
            </SideBlock>
          }
          main={
            !installable ? (
              <section className={cn('rounded-2xl border px-5 py-4', VERDICT_LOOK.unusable.tone)}>
                <p className="flex items-center gap-2.5 text-[15px] font-semibold">
                  <Ban className="verdict h-5 w-5 shrink-0" aria-hidden />
                  {t('desktop.plugins.marketUnavailable')}
                </p>
                <p className="mt-1.5 pl-[30px] text-[13.5px] text-foreground/80">{t(`desktop.plugins.unsupportedSource.${p.source.kind === 'unsupported' ? p.source.reason : 'invalid'}`)}</p>
              </section>
            ) : inspection.status === 'loading' ? (
              <Checking />
            ) : inspection.status === 'failed' ? (
              <section role="alert" className={cn('rounded-2xl border px-5 py-4', VERDICT_LOOK.unusable.tone)}>
                <p className="flex items-center gap-2.5 text-[15px] font-semibold">
                  <Ban className="verdict h-5 w-5 shrink-0" aria-hidden />
                  {t('desktop.plugins.entryFailed')}
                </p>
                <p className="mt-1.5 pl-[30px] text-[13.5px] text-foreground/80">{inspection.error}</p>
                <button type="button" onClick={retry} className={cn(barBtn, 'ml-[30px] mt-3')}>
                  {t('desktop.plugins.retry')}
                </button>
              </section>
            ) : (
              <>
                <VerdictPanel preview={inspection.preview} />
                {inspection.preview.plugin.skills.length > 0 ? (
                  <ReaderSection title={t('desktop.plugins.skillsTitle')} count={inspection.preview.plugin.skills.length} lead={t('desktop.plugins.entrySkillsLead')}>
                    <SkillList skills={inspection.preview.plugin.skills} onOpen={setSkill} />
                  </ReaderSection>
                ) : null}
                {inspection.preview.plugin.mcpServers.length > 0 ? (
                  <ReaderSection title={t('desktop.plugins.mcpServers')} count={inspection.preview.plugin.mcpServers.length} lead={t('desktop.plugins.importMcpHint')}>
                    <ServerPreviewList servers={inspection.preview.plugin.mcpServers} />
                  </ReaderSection>
                ) : null}
              </>
            )
          }
        />
      </div>
      {confirming && preview ? (
        <ImportPluginDialog
          preview={preview}
          agents={agents}
          keepStaging
          onInstalled={() => {
            // Installed: the staged copy became the plugin, there is nothing left to discard.
            staged.current = null
            setConfirming(false)
            onInstalled(preview.plugin.id)
          }}
          onClose={() => setConfirming(false)}
        />
      ) : null}
    </>
  )
}
