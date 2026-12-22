/**
 * Compatibility of a plugin with AION, computed from what the shell found in its files.
 *
 * Role: the catalog only lists names and descriptions; whether a plugin works here is known once the shell
 * has downloaded and inspected it (`plugins.marketInspect`, the same staging as an install). This module turns
 * that inspection into one verdict plus the facts behind it, so the catalog entry page can say before installing
 * whether the plugin works right away, needs setup, needs a program on this computer, or cannot do anything
 * here. The rules mirror `docs/analisi-compatibilita-plugin.md`. Pure, so it is unit-tested without React.
 * Used by: `MarketEntryView.tsx` (catalog entry page) and `PluginReader.tsx` (missing programs of an installed plugin).
 */
import type { PluginInfo } from '@/domain/entities'

/**
 * Overall verdict, most blocking first:
 * - `unusable`: nothing it brings can work here (no skills, and every server is unsupported or lacks its program);
 * - `programs`: a local server needs a program that is not installed (Node.js, uv, Docker…);
 * - `setup`: works once the user types a value the plugin asks for (API key, token, host);
 * - `ready`: works as soon as it is installed.
 */
export type Verdict = 'unusable' | 'programs' | 'setup' | 'ready'

/** The verdict and the facts that explain it, for the compatibility panel. */
export interface Compatibility {
  verdict: Verdict
  /** Programs to install, by display name, without duplicates (`Node.js`, `uv`, `Docker`…). */
  programs: string[]
  /** Values the plugin asks for (required ones only: optional fields never block). */
  requiredFields: number
  /**
   * Remote servers AION can call. Some are public, others ask the user to sign in on first use: that cannot be
   * known before trying, so it is a note, never part of the verdict.
   */
  remoteServers: number
  /** Servers this app cannot run at all, by name (SSE transport, client secret…). */
  unsupportedServers: string[]
  /** Parts of the Claude format AION ignores (`commands`, `agents`, `hooks`…). */
  ignored: string[]
}

/**
 * Display names of the programs plugins launch most often (see the analysis, §2). The command is what the
 * plugin declares; the name is what the user installs. Unknown commands are shown as they are.
 */
const PROGRAM_NAMES: Record<string, string> = {
  npx: 'Node.js',
  node: 'Node.js',
  npm: 'Node.js',
  uvx: 'uv',
  uv: 'uv',
  bun: 'Bun',
  docker: 'Docker',
  php: 'PHP',
  jbang: 'JBang',
  python: 'Python',
  python3: 'Python',
}

/** Name to show for a missing command: `npx` → `Node.js`; the command itself when unknown. */
export function programName(command: string): string {
  return PROGRAM_NAMES[command.toLowerCase().replace(/\.(exe|cmd)$/, '')] ?? command
}

/** Computes the compatibility of `plugin` (an inspected catalog entry, or an installed plugin). */
export function compatibilityOf(plugin: PluginInfo): Compatibility {
  const servers = plugin.mcpServers
  const programs = [...new Set(servers.flatMap((s) => (s.missing && !s.unsupported ? [programName(s.missing)] : [])))]
  const unsupportedServers = servers.filter((s) => s.unsupported).map((s) => s.name)
  // A server works here when AION can run it and its program (if local) is installed.
  const workingServers = servers.filter((s) => !s.unsupported && !s.missing)
  const remoteServers = workingServers.filter((s) => s.transport === 'http').length
  const requiredFields = plugin.configFields.filter((f) => f.required).length
  const canRun = plugin.skills.length > 0 || servers.some((s) => !s.unsupported)

  let verdict: Verdict
  if (!canRun) verdict = 'unusable'
  else if (programs.length > 0) verdict = 'programs'
  else if (requiredFields > 0) verdict = 'setup'
  else verdict = 'ready'
  return { verdict, programs, requiredFields, remoteServers, unsupportedServers, ignored: plugin.unsupported }
}
