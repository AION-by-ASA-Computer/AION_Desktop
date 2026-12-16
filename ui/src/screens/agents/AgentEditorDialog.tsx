/**
 * Dialog to create or edit an agent: name, description and instructions (the prompt).
 *
 * Ported from AION_Agents chat-ui (`components/my-profiles/MyProfileEditorDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/architettura.md, "Profili (agenti)". Differences: one dialog for both creating and editing (the web
 * one asks for a name first), and only two tabs, Instructions and Skills (plugins and their skills; tools and model do not exist here yet).
 * The dialog owns the draft and saves through the `profiles` port.
 * Used by: `AgentsPage`, which reloads its list in `onSaved`.
 */
import { useEffect, useState } from 'react'
import { Bot, Loader2 } from 'lucide-react'

import { fieldCls, ModalShell, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import { AGENT_LIMITS } from '@/data/profiles'
import type { AgentProfile, AgentProfileInput, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { agentErrorText, canSave, formOf, isDirty } from './agent-form'
import { SkillPicker } from './SkillPicker'

/** Caption above each field. */
const labelCls = 'text-xs font-semibold text-foreground'

export function AgentEditorDialog({
  agent,
  onSaved,
  onClose,
}: {
  /** The agent to edit, or null to create one. */
  agent: AgentProfile | null
  /** Called after a successful save; the caller closes the dialog. */
  onSaved: () => void
  onClose: () => void
}) {
  const t = useT()
  const { profiles, plugins } = useData()
  const [form, setForm] = useState<AgentProfileInput>(() => formOf(agent))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The user tried to close with unsaved changes: the footer asks what to do instead of closing.
  const [confirmingClose, setConfirmingClose] = useState(false)

  const [tab, setTab] = useState<'instructions' | 'skills'>('instructions')
  /** Installed plugins for the Skills tab; null while loading. */
  const [installed, setInstalled] = useState<PluginInfo[] | null>(null)
  const [pluginsError, setPluginsError] = useState<string | null>(null)

  // Loaded once per open dialog: plugins only change from their own page.
  useEffect(() => {
    let cancelled = false
    plugins
      .list()
      .then((list) => !cancelled && setInstalled(list))
      .catch((err) => !cancelled && setPluginsError(agentErrorText(err, t)))
    return () => {
      cancelled = true
    }
  }, [plugins, t])

  const tooLong = form.instructions.length > AGENT_LIMITS.instructions

  /** Update some fields; typing again also means the user chose to keep editing. */
  const change = (patch: Partial<AgentProfileInput>) => {
    setForm((f) => ({ ...f, ...patch }))
    setConfirmingClose(false)
  }

  /** Close, unless a save is running or there is something to lose (a click on the backdrop is easy to make). */
  const requestClose = () => {
    if (saving) return
    if (isDirty(form, agent)) setConfirmingClose(true)
    else onClose()
  }

  const save = async () => {
    if (saving || !canSave(form)) return
    setSaving(true)
    setError(null)
    try {
      if (agent) await profiles.update(agent.slug, form)
      else await profiles.create(form)
      onSaved()
    } catch (err) {
      // The dialog stays open with the draft, so nothing the user wrote is lost.
      setError(agentErrorText(err, t))
      setSaving(false)
    }
  }

  return (
    <ModalShell
      wide
      icon={<Bot className="h-5 w-5" aria-hidden />}
      title={agent ? t('myProfilesPage.edit_title', { name: agent.name }) : t('myProfilesPage.new')}
      subtitle={agent ? t('desktop.agents.editSubtitle') : t('desktop.agents.newSubtitle')}
      closeLabel={t('myProfilesPage.cancel')}
      onClose={requestClose}
      footer={
        confirmingClose ? (
          <>
            <p role="alert" className="mr-auto text-xs font-medium text-foreground">
              {t('desktop.agents.unsaved')}
            </p>
            <button type="button" onClick={() => setConfirmingClose(false)} className={secondaryBtn}>
              {t('desktop.agents.keepEditing')}
            </button>
            <button type="button" onClick={onClose} className={cn(secondaryBtn, 'text-destructive')}>
              {t('desktop.agents.discard')}
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={requestClose} disabled={saving} className={secondaryBtn}>
              {t('myProfilesPage.cancel')}
            </button>
            <button type="button" onClick={() => void save()} disabled={saving || !canSave(form)} className={primaryBtn}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              {saving ? t('myProfilesPage.saving') : agent ? t('myProfilesPage.save') : t('myProfilesPage.create')}
            </button>
          </>
        )
      }
    >
      <div className="space-y-5">
        {error ? (
          <p role="alert" className="rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <label className="block space-y-1.5">
          <span className={labelCls}>{t('myProfilesPage.field_name')}</span>
          <input
            autoFocus
            className={fieldCls}
            value={form.name}
            maxLength={AGENT_LIMITS.name}
            placeholder={t('myProfilesPage.name_placeholder')}
            onChange={(e) => change({ name: e.target.value })}
          />
        </label>
        <label className="block space-y-1.5">
          <span className={labelCls}>{t('myProfilesPage.field_description')}</span>
          <input
            className={fieldCls}
            value={form.description}
            maxLength={AGENT_LIMITS.description}
            placeholder={t('desktop.agents.descriptionPlaceholder')}
            onChange={(e) => change({ description: e.target.value })}
          />
        </label>
        <div role="tablist" aria-label={t('desktop.agents.tabsLabel')} className="inline-flex rounded-xl border border-border bg-background p-0.5">
          {(['instructions', 'skills'] as const).map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                'focus-ring h-8 rounded-[10px] px-3.5 text-sm font-medium transition-colors',
                tab === id ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {id === 'instructions' ? t('myProfilesPage.tab_instructions') : t('myProfilesPage.tab_skills')}
            </button>
          ))}
        </div>
        {tab === 'skills' ? (
          <div role="tabpanel">
            {pluginsError ? (
              <p role="alert" className="text-xs text-destructive">
                {pluginsError}
              </p>
            ) : installed === null ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                {t('desktop.plugins.loading')}
              </p>
            ) : (
              <SkillPicker plugins={installed} selection={form.plugins} onChange={(next) => change({ plugins: next })} />
            )}
          </div>
        ) : null}
        <div className={cn('space-y-1.5', tab !== 'instructions' && 'hidden')}>
          <label className="block space-y-1.5">
            <span className={labelCls}>{t('myProfilesPage.tab_instructions')}</span>
            {/* No maxLength: it would silently cut a long pasted prompt. The counter and Save explain the limit. */}
            <textarea
              className={cn(fieldCls, 'min-h-[18rem] resize-y font-mono text-xs leading-relaxed', tooLong && 'border-destructive/60')}
              value={form.instructions}
              aria-invalid={tooLong}
              placeholder={t('myProfilesPage.instructions_placeholder')}
              onChange={(e) => change({ instructions: e.target.value })}
            />
          </label>
          <div className="flex items-start justify-between gap-4 text-xs text-muted-foreground">
            <p>{t('desktop.agents.instructionsHint')}</p>
            <p className={cn('shrink-0 tabular-nums', tooLong && 'text-destructive')}>
              {form.instructions.length.toLocaleString()} / {AGENT_LIMITS.instructions.toLocaleString()}
            </p>
          </div>
        </div>
      </div>
    </ModalShell>
  )
}
