/**
 * Outcome of an approval card (granted / denied / unanswered), shared by the card itself and the compact
 * turn summary.
 *
 * Role: pure logic kept out of `ElicitationCard.tsx` because a component file may only export components
 * (React Fast Refresh, enforced by the `react-refresh/only-export-components` lint rule).
 * Used by: `ElicitationCard`, `CompactTurnActivity`.
 */
import type { ElicitationSegment } from "@/domain/sse/types";

/** What the user's answer to a card amounted to. */
export type Outcome = "granted" | "denied" | "unanswered";

/** Server values that mean "don't allow" (Google: DENY_ONCE). */
export function isDenyValue(value: string | null | undefined): boolean {
  return String(value || "").toUpperCase().startsWith("DENY");
}

/**
 * Final outcome of a card, or null while the user can still answer it.
 *
 * @param seg the approval segment.
 * @param sentChoice choice the user just sent from this card, not yet echoed back by the server (null if none).
 */
export function outcomeOf(seg: ElicitationSegment, sentChoice: string | null): Outcome | null {
  const choice = seg.choice ?? sentChoice;
  if (seg.status === "pending") {
    if (sentChoice !== null) return isDenyValue(sentChoice) ? "denied" : "granted";
    // Restored from history with no live stream behind it: it can no longer be answered.
    return seg.options.length === 0 ? "unanswered" : null;
  }
  if (seg.status === "expired") return "unanswered";
  if (seg.status === "declined") return "denied";
  return isDenyValue(choice) ? "denied" : "granted";
}
