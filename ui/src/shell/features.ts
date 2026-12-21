/**
 * Feature flags of the desktop shell: which web-chat sections exist in this build.
 *
 * Role: the web sidebar always shows (or hides by tenant policy) Integrations, Automations (schedules),
 * My agents and Projects. AION Desktop has Agents, Plugins, Automations and Projects (local, each with a real folder on
 * disk); the others need the AION server or later phases, so their flags are off and the sidebar hides the
 * matching nav link and section. Turning a
 * flag on later only requires the route and data port to exist; the sidebar code is already in place.
 * Used by `Sidebar` (nav items, Projects section) and `use-sidebar-projects`.
 */

/** Which optional sections are available. */
export interface ShellFeatures {
  /** Integrations hub (MCP connectors) at `/integrations`. */
  integrations: boolean
  /** Automations (scheduled jobs) at `/schedules`. */
  schedules: boolean
  /** "Agents" (the user's own profiles) at `/profiles`. */
  profiles: boolean
  /** Plugins and skills at `/plugins`. */
  plugins: boolean
  /** Projects (a folder on the user's disk + instructions + chats) at `/projects`, plus the Projects section of the sidebar. */
  projects: boolean
}

/** Flags of this build: an optional section stays off until its phase lands. */
export const features: ShellFeatures = {
  integrations: false,
  schedules: true,
  profiles: true,
  plugins: true,
  projects: true,
}
