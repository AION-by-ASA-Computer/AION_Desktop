/**
 * Feature flags of the desktop shell: which web-chat sections exist in this build.
 *
 * Role: the web sidebar always shows (or hides by tenant policy) Integrations, Automations (schedules),
 * My agents and Projects. AION Desktop has no pages for them yet (they need the AION server or later
 * phases), so every flag is off and the sidebar hides the matching nav link and section. Turning a
 * flag on later only requires the route and data port to exist; the sidebar code is already in place.
 * Used by `Sidebar` (nav items, Projects section) and `use-sidebar-projects`.
 */

/** Which optional sections are available. */
export interface ShellFeatures {
  /** Integrations hub (MCP connectors) at `/integrations`. */
  integrations: boolean
  /** Automations (scheduled jobs) at `/schedules`. */
  schedules: boolean
  /** "My agents" (private profiles) at `/profiles`. */
  profiles: boolean
  /** Shared project workspaces at `/projects`, plus the Projects section of the sidebar. */
  projects: boolean
}

/** Flags of this build: everything optional is off until its phase lands. */
export const features: ShellFeatures = {
  integrations: false,
  schedules: false,
  profiles: false,
  projects: false,
}
