/**
 * "When to ask" section of a plugin's page: the rule of its tools, for every chat and agent.
 *
 * Role: by default a plugin follows the mode chosen in the chat (reading passes, changing asks unless the chat has full
 * access); here the user makes one plugin stricter or looser. The choice is saved at once. The shell applies it at the
 * next tool call (`decide_mcp` in `src-tauri/src/permissions/mod.rs`).
 * Used by: `PluginReader.tsx`, for plugins with MCP servers other than the app's own (the browser has its questions).
 */
import { useState } from 'react'

import { useData } from '@/data/data-context'
import { GMAIL_PLUGIN_ID } from '@/data/plugins'
import { PLUGIN_RULES, type PluginRule } from '@/domain/permissions'
import type { PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { pluginErrorText } from './plugin-form'
import { ReaderSection } from './reader-parts'

/** The section; `onChanged` gets the rule once saved. */
export function PluginPermission({ plugin, onChanged }: { plugin: PluginInfo; onChanged: (rule: PluginRule) => void }) {
  const t = useT()
  const { plugins } = useData()
  /** The rule being saved: shown as chosen meanwhile. */
  const [saving, setSaving] = useState<PluginRule | null>(null)
  const [error, setError] = useState<string | null>(null)
  const current = saving ?? plugin.permission ?? 'chat'

  const choose = async (rule: PluginRule) => {
    setSaving(rule)
    setError(null)
    try {
      await plugins.setPermission(plugin.id, rule)
      onChanged(rule)
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setSaving(null)
    }
  }

  return (
    <ReaderSection title={t('desktop.plugins.rule.title')} lead={t(plugin.id === GMAIL_PLUGIN_ID ? 'desktop.plugins.rule.leadGmail' : 'desktop.plugins.rule.lead')}>
      <div role="radiogroup" aria-label={t('desktop.plugins.rule.title')} className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
        {PLUGIN_RULES.map((rule) => (
          <label key={rule} className={cn('flex cursor-pointer items-start gap-3 px-5 py-3.5 transition-colors hover:bg-foreground/[0.035] has-[:focus-visible]:bg-foreground/[0.06]', current === rule && 'bg-foreground/[0.035]')}>
            <input type="radio" name="plugin-rule" value={rule} checked={current === rule} disabled={saving !== null} onChange={() => void choose(rule)} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />
            <span className="min-w-0">
              <span className="block text-[13.5px] font-medium">{t(`desktop.plugins.rule.${rule}`)}</span>
              <span className="mt-0.5 block max-w-[68ch] text-[12.5px] leading-snug text-muted-foreground">{t(`desktop.plugins.rule.${rule}Hint`)}</span>
            </span>
          </label>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-2.5 text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
    </ReaderSection>
  )
}
