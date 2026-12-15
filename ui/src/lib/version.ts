/**
 * Ported from AION_Agents chat-ui (`lib/version.ts`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changed: the Next.js `NEXT_PUBLIC_AION_VERSION` build variable became the Vite `VITE_AION_VERSION` one.
 *
 * Role: version string shown by `VersionTag` in the corner of the chat area. Null when the build
 * carried no version, so the tag is hidden instead of showing a guess.
 */
const raw = String(import.meta.env.VITE_AION_VERSION ?? '').trim()

/** "v1.2.3" or null. */
export const AGENT_VERSION: string | null = raw ? `v${raw.replace(/^v/, '')}` : null
