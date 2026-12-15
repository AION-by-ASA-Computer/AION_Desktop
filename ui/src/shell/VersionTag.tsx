/**
 * AION version in the bottom-right corner of the chat area (mounted by `MainShell`).
 *
 * Ported from AION_Agents chat-ui (`components/layout/VersionTag.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Copied as is. Purely informational: muted, tiny, ignores the pointer
 * so it never steals a click from the composer, hidden on narrow screens where the corner belongs
 * to the composer, and absent when the build carries no version.
 */
import { AGENT_VERSION } from '@/lib/version'

/** Version badge, or nothing. */
export function VersionTag() {
  if (!AGENT_VERSION) return null
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute bottom-1 right-3 z-10 hidden select-none text-[10px] tabular-nums tracking-wide text-muted-foreground/70 sm:block"
    >
      {AGENT_VERSION}
    </div>
  )
}
