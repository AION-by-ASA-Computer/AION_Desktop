/**
 * Second step of an import: shows what the chosen folder, zip or skill contains and asks for the OK.
 *
 * Role: the first step (`plugins.importInspect`, with the native file dialog) already copied the plugin to
 * a staging area; nothing is installed until the user confirms here. The dialog says what the plugin can do
 * on the computer (skills can run scripts through `bash`), lists MCP servers with the exact command or URL (a local
 * one runs code on the computer) and the components AION ignores, and lets the user pick the agents that will use it. Closing or cancelling asks
 * the shell to discard the staged copy.
 * the shell to discard the staged copy, unless `keepStaging` says the caller still uses it (the catalog entry page,
 * which shows the same staged copy and discards it when it closes).
 * Used by: `PluginsPage`, which owns the staging id and reloads after `onInstalled`, and `MarketEntryView`.
 */
import { useState } from 'react'
import { AlertTriangle, Loader2, PackagePlus } from 'lucide-react'

import { ModalShell, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { AgentProfile, ImportPreview } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { AgentChoice } from './AgentChoice'
import { importWarningText, pluginErrorText, unsupportedReasonKey } from './plugin-form'

export function ImportPluginDialog({
  preview,
  agents,
  keepStaging = false,
  onInstalled,
  onClose,
}: {
  preview: ImportPreview
  agents: AgentProfile[]
  /** Cancelling only closes the dialog: the caller keeps the staged copy and discards it itself. */
  keepStaging?: boolean
  /** Called after a successful install; the caller closes the dialog. */
  onInstalled: () => void
  /** Called after the staged copy was discarded (cancel or close). */
  onClose: () => void
}) {
  const t = useT()
  const { plugins } = useData()
  const { plugin } = preview
  const warnings = preview.warnings.map((w) => importWarningText(w, t)).filter((w) => w !== null)
  // Only the built-in agent is preselected: third-party code is never switched on for agents the user did not name.
  const [chosen, setChosen] = useState<string[]>(() => agents.filter((a) => a.builtin).map((a) => a.slug))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const install = async () => {
    setBusy(true)
    setError(null)
    try {
      await plugins.importInstall(preview.stagingId, chosen)
      onInstalled()
    } catch (err) {
      setError(pluginErrorText(err, t))
      setBusy(false)
    }
  }

  /** Discard the staged copy, then close. A failed discard does not trap the user: the shell cleans staging at startup. */
  const cancel = async () => {
    if (busy) return
    if (keepStaging) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await plugins.importDiscard(preview.stagingId)
    } catch {
      // Ignored on purpose, see above.
    }
    onClose()
  }

  return (
    <ModalShell
      wide
      icon={<PackagePlus className="h-5 w-5" aria-hidden />}
      title={t('desktop.plugins.importTitle', { name: plugin.name })}
      subtitle={[plugin.version, plugin.description].filter(Boolean).join(' · ') || undefined}
      closeLabel={t('myProfilesPage.cancel')}
      onClose={() => void cancel()}
      footer={
        <>
          <button type="button" onClick={() => void cancel()} disabled={busy} className={secondaryBtn}>
            {t('myProfilesPage.cancel')}
          </button>
          <button type="button" onClick={() => void install()} disabled={busy} className={primaryBtn}>
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            {t('desktop.plugins.install')}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        {error ? (
          <p role="alert" className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        {/* The warning comes first: skills are instructions plus, possibly, scripts the model can run. */}
        <div className="space-y-1.5 rounded-2xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs leading-relaxed">
          <p className="flex items-center gap-2 font-bold text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
            {t('desktop.plugins.importWarningTitle')}
          </p>
          <p className="text-muted-foreground">{t('desktop.plugins.importWarning')}</p>
          {warnings.length > 0 ? (
            <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          ) : null}
        </div>

        <section className="space-y-2">
          <h3 className="text-xs font-semibold">{t(plugin.skills.length === 1 ? 'desktop.plugins.skillsCount_one' : 'desktop.plugins.skillsCount_many', { count: plugin.skills.length })}</h3>
          {plugin.skills.length > 0 ? (
            <ul className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70 bg-card">
              {plugin.skills.map((s) => (
                <li key={s.name} className="px-4 py-2.5">
                  <p className="font-mono text-[13px] font-medium">{s.name}</p>
                  {s.description ? <p className="text-xs text-muted-foreground">{s.description}</p> : null}
                </li>
              ))}
            </ul>
          ) : plugin.mcpServers.length > 0 ? null : (
            <p className="text-xs text-muted-foreground">{t('desktop.plugins.noSkills')}</p>
          )}
        </section>

        {plugin.mcpServers.length > 0 ? (
          <section className="space-y-2">
            <h3 className="text-xs font-semibold">{t('desktop.plugins.mcpServers')}</h3>
            <p className="text-xs text-muted-foreground">{t('desktop.plugins.importMcpHint')}</p>
            <ul className="divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/70 bg-card">
              {plugin.mcpServers.map((s) => (
                <li key={s.name} className="space-y-1 px-4 py-2.5">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-mono text-[13px] font-medium">{s.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {s.transport === 'stdio' ? t('desktop.plugins.mcpLocal') : s.transport === 'http' ? t('desktop.plugins.mcpRemote') : t('desktop.plugins.mcpOther')}
                    </span>
                  </p>
                  {/* The exact command line or URL: this is what the user agrees to by installing. */}
                  <code className="block max-w-full overflow-x-auto whitespace-pre rounded-lg bg-muted/60 px-2.5 py-1.5 font-mono text-[12px]">{s.target}</code>
                  {s.unsupported ? <p className="text-xs text-amber-800 dark:text-amber-200">{t('desktop.plugins.mcpUnsupported', { reason: t(unsupportedReasonKey(s.unsupported)) })}</p> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {plugin.unsupported.length > 0 ? (
          <section className="space-y-1">
            <h3 className="text-xs font-semibold">{t('desktop.plugins.ignored')}</h3>
            <p className="text-xs text-muted-foreground">{t('desktop.plugins.ignoredHint', { names: plugin.unsupported.join(', ') })}</p>
          </section>
        ) : null}

        <AgentChoice agents={agents} selected={chosen} onChange={setChosen} />
      </div>
    </ModalShell>
  )
}
