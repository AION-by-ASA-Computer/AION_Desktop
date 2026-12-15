/**
 * Collapsible section of the sidebar list (Favorites, Projects, Chats) with divider-style header.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changes: extracted into its own file; `"use client"` and Next imports removed.
 */
import type React from "react";
import { ChevronRight } from "lucide-react";

import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import type { SidebarSectionId } from "@/shell/use-collapsed-sections";
import type { dropZoneProps } from "./helpers";

/**
 * Collapsible sidebar section (Favorites, Progetti, Chat).
 *
 * The header is a toggle button with chevron, icon, label and optional count;
 * `action` renders extra controls on the right (e.g. "new folder"). When
 * `dropProps` is given the whole section, header included, accepts dragged
 * chats, so it still works as a drop zone while collapsed.
 */
export function SidebarSection({
  id,
  icon,
  label,
  count,
  open,
  onToggle,
  action,
  isDropTarget = false,
  dropProps,
  children,
}: {
  id: SidebarSectionId;
  icon: React.ReactNode;
  label: string;
  count?: number;
  open: boolean;
  onToggle: (id: SidebarSectionId) => void;
  action?: React.ReactNode;
  isDropTarget?: boolean;
  dropProps?: ReturnType<typeof dropZoneProps>;
  children: React.ReactNode;
}) {
  const t = useT();
  const bodyId = `sidebar-section-${id}`;
  return (
    <section
      {...dropProps}
      className={cn(
        "rounded-xl transition-colors duration-200",
        isDropTarget && "bg-primary/5 ring-1 ring-primary/40",
      )}
    >
      {/* Divider-style header (label + hairline + count + chevron on the right):
          deliberately unlike a folder or project row, so a section is not mistaken for one. */}
      <div className="group/section flex items-center gap-1 pr-1 pt-2 select-none">
        <button
          type="button"
          onClick={() => onToggle(id)}
          aria-expanded={open}
          aria-controls={bodyId}
          title={open ? t("sidebar.section_collapse") : t("sidebar.section_expand")}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-[10px] font-bold uppercase tracking-[0.16em] text-muted-foreground/55 transition-colors hover:text-foreground/80"
        >
          <span className="shrink-0 opacity-80">{icon}</span>
          <span className="shrink-0">{label}</span>
          <span
            className="h-px min-w-4 flex-1 bg-gradient-to-r from-sidebar-border via-sidebar-border/60 to-transparent transition-colors group-hover/section:from-muted-foreground/40"
            aria-hidden
          />
          {count !== undefined && count > 0 ? (
            <span className="shrink-0 text-[10px] font-semibold tracking-normal tabular-nums text-muted-foreground/70">
              {count}
            </span>
          ) : null}
          <ChevronRight
            className={cn(
              "h-3 w-3 shrink-0 opacity-60 transition-transform duration-200 group-hover/section:opacity-100",
              open && "rotate-90",
            )}
            aria-hidden
          />
        </button>
        {action}
      </div>
      {open ? (
        <div id={bodyId} className="space-y-0.5 pb-1 animate-in fade-in-0 duration-150">
          {children}
        </div>
      ) : null}
    </section>
  );
}
