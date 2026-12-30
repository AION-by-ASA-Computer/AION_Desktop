/**
 * Small UI type shared by the chat components that the web app declared inside big layout files.
 *
 * Role: in the web chat-ui `AgentMode` lives in `ChatHeader`, which is not part of the desktop chat, so it is
 * declared here.
 * Used by: `chat/lib/composer-settings.ts`.
 */

/**
 * Agent modes of the web composer. The desktop offers `normal` and `plan` (Plan Mode, run by the
 * `aion-plan` pi extension); the other values are kept only so the ported types still compile.
 */
export type AgentMode = 'normal' | 'plan' | 'ask' | 'debug' | 'deep_research'
