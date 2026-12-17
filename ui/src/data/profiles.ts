/**
 * Port `profiles`: the agents (profiles) the user can create and chat with.
 *
 * Role: replaces the vendor `GET /profiles` and the "my profiles" calls of the web app. The UI says
 * "agents"; code keeps AION's name, "profiles". Used by the Agents page (`screens/agents/`) and by the
 * composer's agent selector. No behaviour here beyond the limits both adapters and the editor share.
 */
import type { AgentProfile, AgentProfileInput } from '@/domain/entities'

/**
 * Maximum lengths of the editable fields, the same as in AION Agents. Mirror of the constants in
 * `src-tauri/src/profiles.rs`, which enforces them; the editor uses them to stop the user while typing.
 */
export const AGENT_LIMITS = { name: 128, description: 1000, instructions: 20_000 } as const

/**
 * Colours an agent can wear, as short ids stored in the agent's card (never CSS). Mirror of `COLORS` in
 * `src-tauri/src/profiles.rs`; the screens map each id to a tuned shade (`screens/agents/agent-look.tsx`).
 */
export const AGENT_COLORS = ['red', 'orange', 'ochre', 'green', 'teal', 'blue', 'violet', 'plum', 'graphite'] as const
/** Id of one of {@link AGENT_COLORS}. */
export type AgentColor = (typeof AGENT_COLORS)[number]

/**
 * Symbols an agent can wear, as ids stored in the agent's card (never SVG): the names of the icons the
 * screens draw. Mirror of `SYMBOLS` in `src-tauri/src/profiles.rs`. `sparkles` is the built-in agent's;
 * the other 24 are offered in the editor.
 */
export const AGENT_SYMBOLS = [
  'sparkles', 'bot', 'calculator', 'mail', 'languages', 'graduation-cap', 'users', 'file-text', 'lightbulb',
  'chart-column', 'calendar', 'scale', 'pen-line', 'book-open', 'briefcase', 'house', 'heart-pulse',
  'shopping-cart', 'megaphone', 'plane', 'leaf', 'camera', 'music', 'wrench', 'code',
] as const
/** Id of one of {@link AGENT_SYMBOLS}. */
export type AgentSymbol = (typeof AGENT_SYMBOLS)[number]

/** Error code carried by {@link ProfileError}. */
export type ProfileErrorCode = 'profile_name_required' | 'profile_too_long' | 'profile_not_found' | 'profile_builtin' | 'profile_invalid_look'

/** Failure of a profile operation the UI can explain. */
export class ProfileError extends Error {
  /** Machine-readable reason, so the UI can show a translated message. */
  readonly code: ProfileErrorCode
  constructor(code: ProfileErrorCode) {
    super(code)
    this.name = 'ProfileError'
    this.code = code
  }
}

/** Port `profiles`. */
export interface ProfilesPort {
  /** All agents: the built-in one first (always present), then the user's by name. */
  list(): Promise<AgentProfile[]>
  /** @throws ProfileError `profile_not_found` when the slug is unknown */
  get(slug: string): Promise<AgentProfile>
  /**
   * Create an agent; the slug is assigned here and never changes.
   *
   * @throws ProfileError when the name is empty or a field is too long
   */
  create(input: AgentProfileInput): Promise<AgentProfile>
  /**
   * Replace the editable fields. Chats already using the agent follow the new text from their next message.
   *
   * @throws ProfileError like {@link create}, or `profile_not_found`
   */
  update(slug: string, input: AgentProfileInput): Promise<AgentProfile>
  /**
   * Delete an agent. Its chats are kept and continue with the built-in agent.
   *
   * @throws ProfileError `profile_builtin` for the built-in agent, or `profile_not_found`
   */
  delete(slug: string): Promise<void>
}
