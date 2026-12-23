/**
 * Pure helpers of the Plugins screen: skill form state, limits check, usage counts, error texts and the
 * rules of the plugin settings form (what is missing, what to save).
 *
 * Role: keeps the rules testable without rendering. The limits are enforced again by the port (Rust in the
 * app); these checks only explain a problem before the user presses Save. `assignSkill` is the one
 * function with side effects: it writes an agent's plugin choice through the `profiles` port.
 * Used by: `PluginsPage`, `SkillEditorDialog`, `ImportPluginDialog`.
 */
import { PluginError, SKILL_LIMITS, SKILL_NAME_PATTERN } from '@/data/plugins'
import type { ProfilesPort } from '@/data/profiles'
import type { AgentProfile, PluginConfigField, PluginConfigValue, PluginInfo, SkillInput } from '@/domain/entities'
import type { useT } from '@/i18n/use-t'
import { formOf } from '../agents/agent-form'
import { capabilityCount, isPluginOn, isSkillOn, setCapabilityOn, setSkillOn } from '../agents/skill-selection'

/** Translation function, as returned by `useT`. */
type Translate = ReturnType<typeof useT>

/** Empty form of a new skill. */
export const emptySkill: SkillInput = { name: '', description: '', body: '' }

/** True when the form differs from what is stored (`null` = a new skill), i.e. closing would lose something. */
export function skillIsDirty(form: SkillInput, stored: SkillInput | null): boolean {
  const base = stored ?? emptySkill
  return form.name !== base.name || form.description !== base.description || form.body !== base.body
}

/** Why the name cannot be used, or null when it is fine (an empty name is "not yet", not an error to show). */
export function skillNameProblem(name: string): 'invalid' | null {
  if (name === '') return null
  return name.length > SKILL_LIMITS.name || !SKILL_NAME_PATTERN.test(name) ? 'invalid' : null
}

/** True when the skill can be saved: valid name, a description and every field within its limit. */
export function skillCanSave(form: SkillInput): boolean {
  return (
    form.name !== '' &&
    skillNameProblem(form.name) === null &&
    form.description.trim() !== '' &&
    form.description.length <= SKILL_LIMITS.description &&
    form.body.length <= SKILL_LIMITS.body
  )
}

/**
 * True when the agent really uses something of `plugin`. The plugin can be on with everything in it off: that is how
 * an agent that lost its last personal skill looks, and it must not count as a user.
 */
export function agentUses(agent: AgentProfile, plugin: PluginInfo): boolean {
  if (!isPluginOn(agent.plugins, plugin.id)) return false
  const { on, total } = capabilityCount(agent.plugins, plugin)
  return on > 0 || total === 0
}

/**
 * Give skill `skill` of `plugin` to the agents with these slugs, and to no other.
 *
 * Needed right after a skill is created, because activation is per agent and a skill nobody mentions counts as on
 * wherever its plugin is on: the agents that already use other personal skills would get the new one too. The chosen
 * agents get this skill only, not the rest of the plugin (`plugin` must already list the new skill). Agents where
 * nothing changes are not written.
 */
export async function assignSkill(profiles: ProfilesPort, slugs: string[], plugin: PluginInfo, skill: string): Promise<void> {
  for (const agent of await profiles.list()) {
    const wanted = slugs.includes(agent.slug)
    if (isSkillOn(agent.plugins, plugin.id, skill) === wanted) continue
    const plugins = wanted ? setCapabilityOn(agent.plugins, plugin, 'skill', skill, true) : setSkillOn(agent.plugins, plugin.id, skill, false)
    await profiles.update(agent.slug, { ...formOf(agent), plugins })
  }
}

/**
 * Text of an import warning. The shell sends stable codes (`src-tauri/src/plugins/import.rs`); an unknown one
 * is shown as is. Null is reserved for codes the dialog shows elsewhere (none today).
 */
export function importWarningText(warning: string, t: Translate): string | null {
  if (warning === 'mcp_local') return t('desktop.plugins.warnMcpLocal')
  if (warning === 'mcp_secrets_reset') return t('desktop.plugins.warnMcpSecretsReset')
  if (warning === 'scripts') return t('desktop.plugins.warnScripts')
  if (warning === 'single_skill') return t('desktop.plugins.warnSingleSkill')
  if (warning.startsWith('replaces:')) return t('desktop.plugins.warnReplaces', { name: warning.slice('replaces:'.length) })
  return warning
}

/** Text shown for a failed operation: a precise message for known codes, the raw error otherwise. */
export function pluginErrorText(err: unknown, t: Translate): string {
  if (err instanceof PluginError) {
    switch (err.code) {
      case 'skill_name_invalid':
        return t('desktop.plugins.errorNameInvalid')
      case 'skill_description_required':
        return t('desktop.plugins.errorDescriptionRequired')
      case 'skill_too_long':
        return t('desktop.plugins.errorTooLong')
      case 'skill_exists':
        return t('desktop.plugins.errorExists')
      case 'skill_not_found':
      case 'plugin_not_found':
      case 'invalid_id':
        return t('desktop.plugins.errorNotFound')
      case 'plugin_builtin':
        return t('desktop.plugins.errorBuiltin')
      case 'plugin_invalid':
      case 'skill_invalid':
        return t('desktop.plugins.errorInvalid')
      case 'plugin_reserved_id':
        return t('desktop.plugins.errorReserved')
      case 'plugin_too_large':
        return t('desktop.plugins.errorTooLarge')
      case 'plugin_unsafe_path':
      case 'plugin_unsafe_mcp':
        return t('desktop.plugins.errorUnsafe')
      case 'config_unknown_field':
        return t('desktop.plugins.errorConfigField')
      case 'config_invalid':
        return t('desktop.plugins.errorConfigInvalid')
      case 'launch_invalid':
        return t('desktop.plugins.launch.errorInvalid')
      case 'launch_unknown_variable':
        // The shell names the reference that has no value.
        return t('desktop.plugins.launch.errorVariable', { name: err.detail ?? '' })
      case 'keychain':
        return t('desktop.plugins.errorKeychain')
      case 'mcp_busy':
        return t('desktop.plugins.mcpErrorBusy')
      case 'mcp_timeout':
        return t('desktop.plugins.mcpErrorTimeout')
      case 'pi_unavailable':
        return t('desktop.plugins.mcpErrorUnavailable')
      case 'server_not_found':
      case 'mcp_action_unknown':
        return t('desktop.plugins.mcpErrorNotFound')
      case 'source_invalid':
        return t('desktop.plugins.errorSourceInvalid')
      case 'download_too_large':
        return t('desktop.plugins.errorTooLarge')
      case 'marketplace_invalid':
        return t('desktop.plugins.errorMarketplaceInvalid')
      case 'marketplace_exists':
        return t('desktop.plugins.errorMarketplaceExists')
      case 'marketplace_not_found':
        return t('desktop.plugins.errorMarketplaceNotFound')
      case 'marketplace_builtin':
        return t('desktop.plugins.errorMarketplaceBuiltin')
      case 'source_unsupported':
        return t('desktop.plugins.errorSourceUnsupported')
      case 'download_failed':
        // The shell's text names the cause (HTTP status, proxy, DNS): shown as it came.
        return t('desktop.plugins.errorDownload', { error: err.detail || err.code })
      case 'connector_not_configured':
        return t('desktop.plugins.connector.errorNotConfigured')
      case 'connector_tenant_invalid':
        return t('desktop.plugins.connector.errorTenant')
      case 'connector_sign_in_required':
        return t('desktop.plugins.connector.errorSignIn')
      case 'connector_cancelled':
        return t('desktop.plugins.connector.errorCancelled')
      case 'connector_timeout':
        return t('desktop.plugins.connector.errorTimeout')
      case 'connector_scope_missing':
        return t('desktop.plugins.connector.errorScope')
      case 'connector_command_invalid':
        return t('desktop.plugins.connector.errorCommand')
      case 'connector_scopes_invalid':
        return t('desktop.plugins.connector.errorScopes')
      case 'connector_network':
        return t('desktop.plugins.connector.errorNetwork', { error: err.detail || err.code })
      case 'connector_refused':
        // The provider's own words (an `AADSTS…` code, `invalid_client`…) are what an administrator looks up.
        return t('desktop.plugins.connector.errorRefused', { error: err.detail || err.code })
      case 'mcp_failed':
        // pi's own text is the useful part (a missing `npx`, a refused connection…): shown as it came.
        return t('desktop.plugins.mcpErrorFailed', { error: err.detail || err.code })
    }
  }
  return t('myProfilesPage.error_generic', { error: err instanceof Error ? err.message : String(err) })
}

/** Key of the translated reason for a server's `unsupported` code (`unsupported_transport:sse`, `auth`…). */
export function unsupportedReasonKey(code: string): string {
  if (code === 'unsupported_transport:sse') return 'desktop.plugins.mcpReason_sse'
  if (code === 'unsupported_transport:ws') return 'desktop.plugins.mcpReason_ws'
  if (code.startsWith('unsupported_transport')) return 'desktop.plugins.mcpReason_transport'
  const known = ['auth', 'headers_helper', 'oauth_client_secret', 'oauth_cimd', 'no_command_or_url']
  return known.includes(code) ? `desktop.plugins.mcpReason_${code}` : 'desktop.plugins.mcpReason_other'
}

/** Keys of the required fields that still have nothing: no stored value, no secret saved, no default. */
export function missingRequired(fields: PluginConfigField[], stored: Record<string, PluginConfigValue>): string[] {
  return fields.filter((f) => f.required && !stored[f.key]?.set && !f.default).map((f) => f.key)
}

/**
 * What to send to `configSet` for the form's `draft`: only the fields the user touched. A sensitive field left
 * empty is skipped (it keeps the saved secret); an empty normal field clears the stored value (`null`).
 */
export function configUpdate(fields: PluginConfigField[], stored: Record<string, PluginConfigValue>, draft: Record<string, string>): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  for (const f of fields) {
    const typed = draft[f.key]
    if (typed === undefined) continue
    if (f.sensitive) {
      if (typed !== '') out[f.key] = typed
    } else if (typed !== (stored[f.key]?.value ?? '')) {
      out[f.key] = typed === '' ? null : typed
    }
  }
  return out
}
