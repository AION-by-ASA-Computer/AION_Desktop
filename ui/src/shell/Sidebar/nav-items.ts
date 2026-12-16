/**
 * Navigation links of the sidebar between the new-conversation button and the search box (Models,
 * Integrations, Automations, My agents, Projects).
 *
 * Role: Models is a desktop-only screen and is always listed. The other entries come from the web
 * sidebar; the desktop gates each one behind a feature flag (`shell/features.ts`) because their pages
 * do not exist yet. Settings is deliberately absent: it is reached from `SidebarProfileMenu`. Kept as
 * pure data so the gating is unit-tested. Used by `Sidebar`.
 */
import { Clock, Cpu, FolderKanban, Plug, UserRound, type LucideIcon } from "lucide-react";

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

/** Models first (right under the new-conversation button), then the entries enabled by `flags` in the web sidebar's order. */
export function sidebarNavItems(flags: ShellFeatures): SidebarNavItem[] {
  const items: SidebarNavItem[] = [{ section: "models", href: "/models", icon: Cpu, labelKey: "desktop.nav.models" }];
  if (flags.integrations) items.push({ section: "integrations", href: "/integrations", icon: Plug, labelKey: "sidebar.integrations" });
  if (flags.schedules) items.push({ section: "schedules", href: "/schedules", icon: Clock, labelKey: "sidebar.schedules" });
  if (flags.profiles) items.push({ section: "profiles", href: "/profiles", icon: UserRound, labelKey: "sidebar.my_profiles" });
  if (flags.projects) items.push({ section: "projects", href: "/projects", icon: FolderKanban, labelKey: "sidebar.projects" });
  return items;
}
