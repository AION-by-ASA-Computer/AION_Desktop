/**
 * The plugins "verified by AION" shown in the Plugins gallery: the connectors that ship with the app.
 *
 * Role: static data the plugin manifest does not carry: the products reached, the provider the user signs in with
 * and the key of the translated description (`desktop.plugins.catalog.<id>`). The logos are in `PluginGlyph.tsx`.
 * Used by: `PluginsPage.tsx`, `PluginTiles.tsx`, `PluginGlyph.tsx`, `PluginReader.tsx`.
 */
import { GMAIL_PLUGIN_ID, MICROSOFT_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile } from '@/domain/entities'
import { isPluginOn } from '../agents/skill-selection'

/** One verified plugin. */
export interface VerifiedPlugin {
  /** Stable id; also the i18n sub-key of its description. */
  id: 'gmail' | 'microsoft'
  /** Built-in plugin that implements it. */
  pluginId: string
  /** Product name: a proper noun, never translated. */
  name: string
  /** Products the plugin reaches (proper nouns, not translated). */
  services: string[]
}

/** The catalog, in display order. */
export const VERIFIED_PLUGINS: VerifiedPlugin[] = [
  { id: 'gmail', pluginId: GMAIL_PLUGIN_ID, name: 'Gmail', services: ['Google'] },
  { id: 'microsoft', pluginId: MICROSOFT_PLUGIN_ID, name: 'Microsoft 365', services: ['Outlook', 'OneDrive', 'To Do'] },
]

/** The catalog entry of a built-in plugin, if any. */
export function verifiedOf(pluginId: string): VerifiedPlugin | undefined {
  return VERIFIED_PLUGINS.find((v) => v.pluginId === pluginId)
}

/**
 * True when a verified plugin is in use: its company app is filled in and at least one agent has it on. It ships with
 * the app, so nobody "installs" it; this is the moment the gallery moves it from "Verified" to "Installed".
 *
 * @param configured ids of the connectors whose settings are complete
 */
export function verifiedInUse(entry: VerifiedPlugin, configured: ReadonlySet<string>, agents: AgentProfile[]): boolean {
  return configured.has(entry.pluginId) && agents.some((a) => isPluginOn(a.plugins, entry.pluginId))
}

/** True when `q` (already lower-cased and trimmed) occurs in the entry's name, description or one of its services. */
export function verifiedMatches(entry: VerifiedPlugin, q: string, description: string): boolean {
  return [entry.name, description, ...entry.services].some((s) => s.toLocaleLowerCase().includes(q))
}
