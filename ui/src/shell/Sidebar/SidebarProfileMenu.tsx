/**
 * Profile button at the bottom of the sidebar and its popover: language, theme and settings.
 *
 * Ported from AION_Agents chat-ui (`components/layout/SidebarProfileMenu.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Reduced for the desktop: no login/logout, admin panel
 * or server-side language sync (there are no accounts); the language list, which the web version
 * keeps on the settings page, is offered here as the brief requires. Language changes go through
 * the local `i18n-store` only. Used by `Sidebar`, in the expanded footer and in the collapsed rail.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, ChevronUp, Globe, Moon, Settings, Sun } from "lucide-react";

import { cn } from "@/lib/cn";
import { getLocale, setLocale, subscribe, type Locale } from "@/i18n/i18n-store";
import { LOCALE_OPTIONS, localeOption } from "@/i18n/locale-options";
import { useT } from "@/i18n/use-t";
import { useChatTheme } from "@/lib/theme/chat-theme";
import { profileInitials, resolveProfileColor } from "@/lib/profile/user-appearance";
import { Link } from "@/router";

/**
 * @param profileLabel display name of the local user
 * @param profileSubtitle secondary line (identifier), may be empty
 * @param profileColor accent id or hex of the avatar
 * @param variant "expanded" = full-width footer button, "collapsed" = round avatar of the rail
 */
export function SidebarProfileMenu({
  profileLabel,
  profileSubtitle,
  profileColor,
  variant = "expanded",
}: {
  profileLabel: string;
  profileSubtitle?: string;
  profileColor?: string;
  variant?: "expanded" | "collapsed";
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  /** Close the popover and fold the language list, so it reopens in its default state. */
  const closeMenu = useCallback(() => {
    setOpen(false);
    setLangOpen(false);
  }, []);
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});
  const [theme, setTheme] = useChatTheme();
  const locale = useSyncExternalStore(subscribe, getLocale, () => "en" as Locale);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  // The popover is portalled (the sidebar clips overflow), so it is positioned from the trigger's rect.
  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    if (variant === "collapsed") {
      // Beside the rail, aligned to the avatar's bottom edge.
      setMenuStyle({
        position: "fixed",
        left: rect.right + 8,
        bottom: window.innerHeight - rect.bottom,
        width: 256,
        zIndex: 60,
      });
      return;
    }
    // Above the footer button, as wide as it (at least 248px).
    setMenuStyle({
      position: "fixed",
      left: rect.left,
      bottom: window.innerHeight - rect.top + 8,
      width: Math.max(rect.width, 248),
      zIndex: 60,
    });
  }, [open, variant, langOpen]);

  // Click outside closes the popover; closing also folds the language list.
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (menuRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      closeMenu();
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open, closeMenu]);

  const currentLocale = localeOption(locale);
  const accentColor = resolveProfileColor({ profile_color: profileColor });
  const initials = profileInitials(profileLabel);

  const avatarNode = (
    <div
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white",
        variant === "collapsed" ? "h-9 w-9 text-xs" : "h-8 w-8 text-xs",
      )}
      style={{ backgroundColor: accentColor }}
    >
      {initials}
    </div>
  );

  const themeButton = (value: "light" | "dark", Icon: typeof Sun, label: string) => (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={theme === value}
      onClick={() => setTheme(value)}
      className={cn(
        "focus-ring flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition",
        theme === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
      )}
    >
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {label}
    </button>
  );

  const popover = open ? (
    <div
      ref={popoverRef}
      style={menuStyle}
      className="overflow-hidden rounded-xl border border-border bg-card/95 p-1 shadow-lg backdrop-blur-md animate-in fade-in-0 zoom-in-95 duration-150"
      role="menu"
    >
      <div className="border-b border-border/45 px-3 py-2.5">
        <div className="truncate text-sm font-semibold text-foreground">{profileLabel}</div>
        {profileSubtitle ? <div className="truncate text-xs text-muted-foreground">{profileSubtitle}</div> : null}
      </div>

      <div className="space-y-1 p-1">
        <div className="rounded-lg px-2.5 py-2">
          <div className="mb-2 text-[0.714em] font-bold uppercase tracking-wider text-muted-foreground">
            {t("sidebar.profile_menu.appearance")}
          </div>
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted/40 p-0.5">
            {themeButton("light", Sun, t("sidebar.profile_menu.theme_light"))}
            {themeButton("dark", Moon, t("sidebar.profile_menu.theme_dark"))}
          </div>
        </div>

        {/* Language: a collapsible list (the web app keeps it in Settings). */}
        <div className="rounded-lg px-1 py-0.5">
          <button
            type="button"
            aria-expanded={langOpen}
            onClick={() => setLangOpen((v) => !v)}
            className="focus-ring flex w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-sm text-muted-foreground transition hover:bg-muted/55 hover:text-foreground"
          >
            <Globe className="h-4 w-4 shrink-0" aria-hidden />
            <span className="flex-1 text-left font-medium">{t("sidebar.profile_menu.language")}</span>
            <span className="text-xs">
              {currentLocale.flag} {currentLocale.name}
            </span>
            <ChevronDown className={cn("h-3.5 w-3.5 transition-transform", langOpen && "rotate-180")} aria-hidden />
          </button>
          {langOpen ? (
            <div className="mt-1 space-y-0.5">
              {LOCALE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  role="menuitemradio"
                  aria-checked={opt.code === locale}
                  onClick={() => {
                    setLocale(opt.code);
                    setLangOpen(false);
                  }}
                  className={cn(
                    "focus-ring flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition hover:bg-muted/55",
                    opt.code === locale ? "font-semibold text-foreground" : "text-muted-foreground",
                  )}
                >
                  <span aria-hidden>{opt.flag}</span>
                  <span className="flex-1">{opt.name}</span>
                  {opt.code === locale ? <Check className="h-3.5 w-3.5" aria-hidden /> : null}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <div className="space-y-0.5 border-t border-border/45 p-1">
        <Link
          href="/settings"
          role="menuitem"
          className="focus-ring flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm text-muted-foreground transition hover:bg-muted/55 hover:text-foreground"
          onClick={closeMenu}
        >
          <Settings className="h-4 w-4 shrink-0" aria-hidden />
          <span className="font-medium">{t("sidebar.settings")}</span>
        </Link>
      </div>
    </div>
  ) : null;

  return (
    <div ref={menuRef} className={cn("relative", variant === "expanded" && "w-full")}>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => (open ? closeMenu() : setOpen(true))}
        className={cn(
          "focus-ring transition",
          variant === "collapsed"
            ? "inline-flex h-9 w-9 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary hover:bg-primary/20"
            : "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left hover:bg-muted/60",
          open && variant === "expanded" && "bg-muted/60",
        )}
        aria-expanded={open}
        aria-haspopup="menu"
        title={profileLabel}
      >
        {avatarNode}
        {variant === "expanded" ? (
          <>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{profileLabel}</div>
              <div className="truncate text-xs text-muted-foreground">{profileSubtitle || t("sidebar.profile")}</div>
            </div>
            {open ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
          </>
        ) : null}
      </button>

      {typeof document !== "undefined" && popover ? createPortal(popover, document.body) : null}
    </div>
  );
}
