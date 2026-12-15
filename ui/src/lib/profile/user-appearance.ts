/**
 * Avatar helpers for the local user: initials and accent colour.
 *
 * Ported from AION_Agents chat-ui (`lib/profile/user-appearance.ts`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Reduced to what the sidebar profile menu needs (the profile editor
 * and the "profile updated" broadcast are not part of the desktop). Used by `SidebarProfileMenu`.
 */

/** Optional appearance settings of a user (the desktop only ever reads the colour). */
export type UserAppearanceMetadata = {
  profile_color?: string;
  avatar_url?: string;
};

/** Accent colours selectable for the avatar; `value` is the CSS colour used as background. */
export const PROFILE_ACCENT_COLORS = [
  { id: "violet", value: "#8b5cf6", className: "bg-violet-500" },
  { id: "blue", value: "#3b82f6", className: "bg-blue-500" },
  { id: "cyan", value: "#06b6d4", className: "bg-cyan-500" },
  { id: "emerald", value: "#10b981", className: "bg-emerald-500" },
  { id: "amber", value: "#f59e0b", className: "bg-amber-500" },
  { id: "rose", value: "#f43f5e", className: "bg-[#f43f5e]" }, // literal: rose-* follows tenant branding
  { id: "slate", value: "#64748b", className: "bg-slate-500" },
  { id: "primary", value: "", className: "bg-primary" },
] as const;

/** Up to two initials of a display name ("?" when empty). */
export function profileInitials(label: string): string {
  const cleaned = label.trim();
  if (!cleaned) return "?";
  const parts = cleaned.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return cleaned.slice(0, 2).toUpperCase();
}

/** CSS colour of the avatar: the stored id/hex, or the first accent when unset or unknown. */
export function resolveProfileColor(metadata?: UserAppearanceMetadata | null): string {
  const stored = metadata?.profile_color?.trim();
  if (stored) {
    const match = PROFILE_ACCENT_COLORS.find((c) => c.id === stored || c.value === stored);
    if (match?.value) return match.value;
    if (stored.startsWith("#")) return stored;
  }
  return PROFILE_ACCENT_COLORS[0].value;
}
