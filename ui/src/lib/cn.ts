/**
 * Ported from AION_Agents chat-ui (`lib/cn.ts`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied as is apart from the removal of the Next.js-only "use client" directive.
 */
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
