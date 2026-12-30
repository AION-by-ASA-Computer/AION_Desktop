/**
 * Readable names for tool calls, as the chat shows them.
 *
 * pi names the tools of MCP servers `mcp__<server>__<tool>`: `mcp__browser__navigate` for the
 * built-in agent browser, `mcp__plugin_<plugin>_<server>__<tool>` for installed plugins (the names
 * Claude Code uses, see `src-tauri/src/plugins/mcp.rs`, `pi_name`). Those names are what the model
 * sees and must stay as they are, but they read like code. The chat shows instead:
 * - for the agent browser, "Browser · Apri pagina" (translated, from `browser.tools.*`);
 * - for other MCP tools, the server and the tool in plain words: "acme db · run query";
 * - pi's own tools (`read`, `bash`, ...) unchanged: they are already short.
 * The raw name stays available as a tooltip for technical users.
 *
 * Used by the tool cards (`WebResearchViews.tsx`) and the permission card (`ElicitationCard.tsx`)
 * and the context meter (`ContextMeter.tsx`).
 */

/** Tools of the built-in browser server that have a translated label (`browser.tools.<name>`). */
const BROWSER_TOOLS = new Set([
  'navigate',
  'read',
  'snapshot',
  'screenshot',
  'tabs',
  'click',
  'type',
  'select',
  'press',
  'scroll',
  'wait',
  'video',
  'dialog',
  'tab',
  'handoff',
])

/** Server names of the agent browser: the current one and the one older chats were saved with. */
const BROWSER_SERVERS = new Set(['browser', 'plugin_aion_browser'])

/** Splits `mcp__<server>__<tool>`; null for any other name. The tool part may itself contain `__`. */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  if (!name.startsWith('mcp__')) return null
  const rest = name.slice('mcp__'.length)
  const cut = rest.indexOf('__')
  if (cut <= 0 || cut + 2 >= rest.length) return null
  return { server: rest.slice(0, cut), tool: rest.slice(cut + 2) }
}

/** `run_query` → `run query`. */
function words(identifier: string): string {
  return identifier.replace(/[_-]+/g, ' ').trim()
}

/** `plugin_<plugin>_<server>` → "<plugin> <server>". */
const pluginWords = (server: string) => words(server.replace(/^plugin_/, ''))

/**
 * Name of an MCP server for people: `plugin_<plugin>_<server>` → "<plugin> <server>".
 *
 * @param t the translation function of `useT`
 */
export function serverDisplayName(server: string, t: (key: string) => string): string {
  return BROWSER_SERVERS.has(server) ? t('browser.button') : pluginWords(server)
}

/**
 * Name of the tool `name` for people.
 *
 * @param t the translation function of `useT`
 */
export function toolDisplayName(name: string, t: (key: string) => string): string {
  // Plan Mode's own tool (registered by the `aion-plan` extension): translated label, not raw code.
  if (name === 'plan_step_done') return t('plan.tool.step_done')
  const mcp = parseMcpToolName(name)
  if (!mcp) return name
  if (BROWSER_SERVERS.has(mcp.server) && BROWSER_TOOLS.has(mcp.tool)) {
    return `${t('browser.button')} · ${t(`browser.tools.${mcp.tool}`)}`
  }
  // Installed plugins: `plugin_<plugin>_<server>` → "<plugin> <server>".
  return `${pluginWords(mcp.server)} · ${words(mcp.tool)}`
}
