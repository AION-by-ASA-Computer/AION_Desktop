/**
 * Pure helpers of the "On-Premise" models tab (kept apart from the component so React Fast
 * Refresh only sees components in `OnPremTab.tsx`, and so they can be unit-tested).
 */

/** Token counts as the user reads them: 262144 → "262K", 800 → "800". */
export function formatTokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}K` : String(n)
}
