/**
 * Entries and active-state rule of the desktop nav bar (Models, Settings, Debug).
 *
 * Role: data and pure logic split from `DesktopNavBar.tsx` so that file exports only a component
 * (fast refresh) and the rule can be unit-tested. To add a desktop button, add a line to
 * {@link DESKTOP_NAV} and a route in `App.tsx`. Used by `DesktopNavBar`.
 */
import { Bug, Cpu, Settings, type LucideIcon } from "lucide-react";

/** One desktop-only entry of the bar. */
export interface DesktopNavItem {
  /** Route opened by the button; it must be handled by `App.tsx`. */
  href: string;
  icon: LucideIcon;
  /** Key of the label in the locale files. */
  labelKey: string;
}

/** Entries shown under the conversation list, in display order. */
export const DESKTOP_NAV: ReadonlyArray<DesktopNavItem> = [
  { href: "/models", icon: Cpu, labelKey: "desktop.nav.models" },
  { href: "/settings", icon: Settings, labelKey: "sidebar.settings" },
  { href: "/debug", icon: Bug, labelKey: "desktop.nav.debug" },
];

/** True when `pathname` is the entry's route or one of its sub-routes (e.g. `/settings/providers`). */
export function isNavActive(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}
