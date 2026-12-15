/**
 * Navigation bar of the AION Desktop sections (Models, Settings, Diagnostics) shown under the
 * conversation list.
 *
 * Role: these entries exist only in the desktop app, so they live in their own bar, separated by a
 * hairline from the chat navigation (as in the previous desktop UI, `legacy/screens/DesktopMainShell`).
 * The entries are in `desktop-nav.ts` (add a line there and a route in `App.tsx`). Used by `MainShell`.
 */
import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { Link, usePathname } from "@/router";
import { DESKTOP_NAV, isNavActive } from "./desktop-nav";

/**
 * @param collapsed true when the sidebar is the narrow icon rail: only icons are rendered then
 */
export function DesktopNavBar({ collapsed }: { collapsed: boolean }) {
  const t = useT();
  const pathname = usePathname();
  return (
    <nav
      aria-label={t("desktop.nav.desktopSection")}
      className={cn(
        "flex shrink-0 border-t border-sidebar-border/45",
        collapsed ? "flex-col items-center gap-1.5 py-3" : "flex-col gap-1 px-2.5 py-2.5",
      )}
    >
      {DESKTOP_NAV.map((item) => {
        const Icon = item.icon;
        const label = t(item.labelKey);
        const active = isNavActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            title={label}
            aria-label={label}
            aria-current={active ? "page" : undefined}
            // Same look as the chat navigation rows of `Sidebar`, so the added buttons do not look foreign.
            className={cn(
              "focus-ring transition-all duration-200",
              collapsed
                ? "inline-flex h-9 w-9 items-center justify-center rounded-xl"
                : "group flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium",
              active
                ? "border border-primary/15 bg-primary/10 text-primary dark:border-white/10 dark:bg-white/10 dark:text-foreground"
                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {collapsed ? null : <span className="truncate">{label}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
