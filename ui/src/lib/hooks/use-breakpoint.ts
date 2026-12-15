/**
 * Ported from AION_Agents chat-ui (`lib/hooks/use-breakpoint.ts`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied as is apart from the removal of the Next.js-only "use client" directive.
 */

import { useSyncExternalStore } from "react";

function subscribeMq(query: string, cb: () => void) {
  const mq = window.matchMedia(query);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
}

function getMq(query: string) {
  return () => window.matchMedia(query).matches;
}

/** `true` when viewport is at least Tailwind `lg` (1024px). */
export function useIsLgUp(): boolean {
  return useSyncExternalStore(
    (cb) => subscribeMq("(min-width: 1024px)", cb),
    getMq("(min-width: 1024px)"),
    () => true,
  );
}
