/**
 * "Browser" pill of the chat header: opens the agent screen (the `browser` tab of the right dock).
 *
 * Shortcut to `dock/browser/BrowserPanel.tsx` (docs/piano-browser-integrato.md, phase 2): the tab
 * is also in the dock tab bar, but the dock opens on its last tab, so the browser gets its own
 * entry point. Clicking it again while the browser tab is shown closes the dock.
 *
 * When the agent opens a page (the `navigate` browser tool, see `dock/browser/agent-activity.ts`) and
 * the dock is closed, the pill opens the browser tab so the user sees what the agent does; a dot
 * marks the pill while the agent is using the browser. When the agent hands control to the user
 * (the `handoff` browser tool: sign in, CAPTCHA, ...) the browser tab is shown whatever the dock showed, since
 * the agent waits for the user there; the dot then takes the warning colour.
 *
 * It looks at the open chat only: an agent that browses in another chat works on tabs of its own, and
 * opening the panel here for it would show the wrong page (BrowserWaitNotice.tsx says when it needs the user).
 *
 * Hidden when the company's IT turned the agent browser off (`useBrowserEnabled`).
 *
 * Rendered by `ChatHeader` on chat routes only (the dock exists only there).
 */
import { useEffect } from "react";
import { Globe } from "lucide-react";
import { useShellActions, useShellChrome } from "@/shell/shell-context";
import { useT } from "@/i18n/use-t";
import { cn } from "@/lib/cn";
import { useAgentBrowserActivity } from "@/dock/browser/agent-activity";
import { useBrowserControl, useBrowserEnabled } from "@/dock/browser/control";
import { useBrowserSession } from "@/dock/browser/session";

/** Header pill that toggles the browser tab of the dock. Mounted once per chat (React `key`). */
export function BrowserDockButton({ conversationId }: { conversationId: string }) {
  const t = useT();
  const session = useBrowserSession(conversationId);
  const { setDockTab } = useShellActions();
  const { dockTab } = useShellChrome();
  const active = dockTab === "browser";
  // Open the panel when the agent opens a page, unless the user already shows another dock tab.
  const { activity: agent } = useAgentBrowserActivity(session, (activity) => {
    if ((activity.action === "navigate" || activity.action === "tab") && dockTab === "none") setDockTab("browser");
  });
  const control = useBrowserControl(session);
  const handoff = control.mode === "handoff";
  // A handoff needs the user in the browser panel: show it when one starts.
  useEffect(() => {
    if (handoff) setDockTab("browser");
  }, [handoff, setDockTab]);
  const enabled = useBrowserEnabled();
  if (!enabled) return null;

  return (
    <button
      type="button"
      onClick={() => setDockTab(active ? "none" : "browser")}
      aria-pressed={active}
      className={cn(
        "focus-ring inline-flex shrink-0 items-center gap-1.5 rounded-full border border-black/[0.08] dark:border-white/[0.08] bg-card/60 dark:bg-card/40 py-1.5 pl-2 pr-2 @md:pr-3 text-xs font-medium text-muted-foreground backdrop-blur-xl shadow-2xs transition-all duration-200 hover:text-foreground hover:bg-muted/60",
        active && "bg-muted text-foreground"
      )}
      title={t("browser.open_panel")}
      aria-label={t("browser.open_panel")}
    >
      <span className="relative inline-flex">
        <Globe size={15} aria-hidden />
        {agent || handoff ? (
          <span
            className={cn("absolute -right-0.5 -top-0.5 h-1.5 w-1.5 animate-pulse rounded-full", handoff ? "bg-warning" : "bg-primary")}
            aria-hidden
          />
        ) : null}
      </span>
      {/* Label follows the width of the chat header (its `@container`), not of the window. */}
      <span className="hidden @md:inline">{t("browser.button")}</span>
    </button>
  );
}
