/**
 * Navigation links of the sidebar above the search box (Integrations, Automations, My agents, Projects).
 *
 * Role: the web sidebar always lists these; the desktop gates each one behind a feature flag
 * (`shell/features.ts`) because their pages do not exist yet, so with the current build the list is
 * empty. Kept as pure data so the gating is unit-tested. Used by `Sidebar`.
 */
import { Clock, FolderKanban, Plug, UserRound, type LucideIcon } from "lucide-react";

import type { ShellFeatures } from "@/shell/features";
import type { ShellSection } from "@/shell/use-conversation-threads";

/** One chat-navigation entry. */
export interface SidebarNavItem {
  section: ShellSection;
  href: string;
  icon: LucideIcon;
  /** Key of the label in the locale files. */
  labelKey: string;
}

/** Entries enabled by `flags`, in the web sidebar's order. */
export function sidebarNavItems(flags: ShellFeatures): SidebarNavItem[] {
  const items: SidebarNavItem[] = [];
  if (flags.integrations) items.push({ section: "integrations", href: "/integrations", icon: Plug, labelKey: "sidebar.integrations" });
  if (flags.schedules) items.push({ section: "schedules", href: "/schedules", icon: Clock, labelKey: "sidebar.schedules" });
  if (flags.profiles) items.push({ section: "profiles", href: "/profiles", icon: UserRound, labelKey: "sidebar.my_profiles" });
  if (flags.projects) items.push({ section: "projects", href: "/projects", icon: FolderKanban, labelKey: "sidebar.projects" });
  return items;
}
