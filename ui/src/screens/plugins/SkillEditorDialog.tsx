/**
 * Dialog to create or edit one of the user's own skills: name, description and instructions (the `SKILL.md` body).
 *
 * Role: modelled on `screens/agents/AgentEditorDialog.tsx` (draft owned by the dialog, unsaved-changes footer,
 * errors shown in place). The name is the folder of the skill, so it is typed only when creating. A new skill
 * also asks in which agents to use it, because nothing is active until an agent chooses it.
 * Used by: `PluginsPage`, which reloads its lists in `onSaved`.
 */
import { useEffect, useState } from 'react'
import { Loader2, Sparkles } from 'lucide-react'

import { fieldCls, ModalShell, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import { PERSONAL_PLUGIN_ID, SKILL_LIMITS } from '@/data/plugins'
import type { AgentProfile, SkillInput } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { AgentChoice } from './AgentChoice'
import { assignSkill, emptySkill, pluginErrorText, skillCanSave, skillIsDirty, skillNameProblem } from './plugin-form'

/** Caption above each field. */
const labelCls = 'text-xs font-semibold text-foreground'

export function SkillEditorDialog({
  skillName,
  agents,
  onSaved,
  onClose,
}: {
  /** Name of the skill to edit, or null to create one. */
  skillName: string | null
  /** All agents, for the "use in" choice of a new skill. */
  agents: AgentProfile[]
  /** Called after a successful save; the caller closes the dialog. */
  onSaved: () => void
  onClose: () => void
}) {
  const t = useT()
  const { plugins, profiles } = useData()
  const editing = skillName !== null
  /** What is stored (null for a new skill, and until an existing one is read). */
  const [stored, setStored] = useState<SkillInput | null>(null)
  const [form, setForm] = useState<SkillInput>(emptySkill)
  const [loading, setLoading] = useState(editing)
  // A new skill starts with the built-in agent selected: the most common choice, and the one the user is chatting with.
  const [chosen, setChosen] = useState<string[]>(() => agents.filter((a) => a.builtin).map((a) => a.slug))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmingClose, setConfirmingClose] = useState(false)

  // Read the body of the skill being edited (the list only carries name and description).
  useEffect(() => {
    if (skillName === null) return
    let cancelled = false
    plugins
      .getSkill(skillName)
      .then((skill) => {
        if (cancelled) return
        setStored(skill)
        setForm(skill)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(pluginErrorText(err, t))
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [plugins, skillName, t])

  const nameProblem = skillNameProblem(form.name)
  const bodyTooLong = form.body.length > SKILL_LIMITS.body

  const change = (patch: Partial<SkillInput>) => {
    setForm((f) => ({ ...f, ...patch }))
    setConfirmingClose(false)
  }

  /** Close, unless a save is running or there is something to lose. */
  const requestClose = () => {
    if (saving) return
    if (skillIsDirty(form, stored)) setConfirmingClose(true)
    else onClose()
  }

  const save = async () => {
    if (saving || loading || !skillCanSave(form)) return
    setSaving(true)
    setError(null)
    try {
      if (editing) await plugins.updateSkill(skillName, form)
      else {
        await plugins.createSkill(form)
        // The skill exists now; who uses it is a second, separate write. It is needed even with no agent chosen:
        // agents that already use personal skills would otherwise get this one too.
        const mine = (await plugins.list()).find((p) => p.id === PERSONAL_PLUGIN_ID)
        if (mine) await assignSkill(profiles, chosen, mine, form.name)
      }
      onSaved()
    } catch (err) {
      // The dialog stays open with the draft, so nothing the user wrote is lost.
      setError(pluginErrorText(err, t))
      setSaving(false)
    }
  }

  return (
    <ModalShell
      wide
      icon={<Sparkles className="h-5 w-5" aria-hidden />}
      title={editing ? t('desktop.plugins.editSkillTitle', { name: skillName }) : t('desktop.plugins.newSkill')}
      subtitle={editing ? t('desktop.plugins.editSkillSubtitle') : t('desktop.plugins.newSkillSubtitle')}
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
            <button type="button" onClick={() => void save()} disabled={saving || loading || !skillCanSave(form)} className={primaryBtn}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              {saving ? t('myProfilesPage.saving') : editing ? t('myProfilesPage.save') : t('myProfilesPage.create')}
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
          <span className={labelCls}>{t('desktop.plugins.fieldName')}</span>
          <input
            autoFocus={!editing}
            className={cn(fieldCls, 'font-mono', nameProblem && 'border-destructive/60')}
            value={form.name}
            // The name is the folder on disk: it cannot change once the skill exists.
            disabled={editing}
            maxLength={SKILL_LIMITS.name}
            aria-invalid={nameProblem !== null}
            placeholder={t('desktop.plugins.namePlaceholder')}
            onChange={(e) => change({ name: e.target.value })}
          />
          <span className={cn('block text-xs', nameProblem ? 'text-destructive' : 'text-muted-foreground')}>
            {nameProblem ? t('desktop.plugins.errorNameInvalid') : t('desktop.plugins.nameHint')}
          </span>
        </label>
        <label className="block space-y-1.5">
          <span className={labelCls}>{t('myProfilesPage.field_description')}</span>
          <input
            className={fieldCls}
            value={form.description}
            maxLength={SKILL_LIMITS.description}
            placeholder={t('desktop.plugins.descriptionPlaceholder')}
            onChange={(e) => change({ description: e.target.value })}
          />
          <span className="block text-xs text-muted-foreground">{t('desktop.plugins.descriptionHint')}</span>
        </label>
        <div className="space-y-1.5">
          <label className="block space-y-1.5">
            <span className={labelCls}>{t('myProfilesPage.tab_instructions')}</span>
            {/* No maxLength: it would silently cut a long pasted text. The counter and Save explain the limit. */}
            <textarea
              className={cn(fieldCls, 'min-h-[16rem] resize-y font-mono text-xs leading-relaxed', bodyTooLong && 'border-destructive/60')}
              value={form.body}
              disabled={loading}
              aria-invalid={bodyTooLong}
              placeholder={t('desktop.plugins.bodyPlaceholder')}
              onChange={(e) => change({ body: e.target.value })}
            />
          </label>
          <p className={cn('text-right text-xs tabular-nums text-muted-foreground', bodyTooLong && 'text-destructive')}>
            {form.body.length.toLocaleString()} / {SKILL_LIMITS.body.toLocaleString()}
          </p>
        </div>
        {!editing ? <AgentChoice agents={agents} selected={chosen} onChange={setChosen} /> : null}
      </div>
    </ModalShell>
  )
}
