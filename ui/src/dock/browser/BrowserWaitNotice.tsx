/**
 * BrowserWaitNotice — card above the chat composer while the agent waits for the user in the
 * agent browser (plan 1.8 / 2.4, `control.ts`).
 *
 * During a handoff (`browser_handoff`: sign in, CAPTCHA, ...) the agent's tool call stays open for
 * as long as the user needs, and a running tool card alone reads as "the agent is busy or stuck".
 * This card says plainly that the agent is waiting for the user, what it asks, and that it resumes
 * by itself; it offers the same actions as the Browser panel banner ("Ho finito", "Annulla") plus a
 * shortcut to show the panel. When the user took control ("Prendo io il controllo") it reminds them
 * that the agent waits until control is given back.
 *
 * Rendered by `chat/ChatView.tsx` above the composer. The control state is app-wide (one agent
 * browser), so the card shows in whichever chat is open.
 */
import { Hand } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { useShellActions, useShellChrome } from '@/shell/shell-context'
import { releaseControl, useBrowserControl } from './control'

/** The waiting card, or nothing while the agent drives. */
export function BrowserWaitNotice() {
  const t = useT()
  const control = useBrowserControl()
  const { setDockTab } = useShellActions()
  const { dockTab } = useShellChrome()
  if (control.mode === 'agent') return null

  const handoff = control.mode === 'handoff'
  const button = 'shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition-colors'
  return (
    <div
      role="status"
      className="mb-2 flex w-full animate-in items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-sm duration-200 fade-in-0"
    >
      <Hand size={16} className="mt-0.5 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-foreground">{t(handoff ? 'browser.wait_title' : 'browser.wait_user_title')}</p>
        {handoff ? <p className="break-words text-foreground/90">{control.reason}</p> : null}
        <p className="text-xs text-muted-foreground">
          {t(handoff ? (control.kind === 'other' ? 'browser.wait_hint_manual' : 'browser.wait_hint_auto') : 'browser.wait_user_hint')}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {dockTab !== 'browser' ? (
          <button type="button" onClick={() => setDockTab('browser')} className={cn(button, 'text-foreground hover:bg-muted/60')}>
            {t('browser.wait_show')}
          </button>
        ) : null}
        {handoff ? (
          <button type="button" onClick={() => void releaseControl(true).catch(() => {})} className={cn(button, 'text-muted-foreground hover:bg-muted/60')}>
            {t('browser.handoff_cancel')}
          </button>
        ) : null}
        <button type="button" onClick={() => void releaseControl().catch(() => {})} className={cn(button, 'bg-warning text-white hover:bg-warning/90')}>
          {t(handoff ? 'browser.handoff_done' : 'browser.give_back')}
        </button>
      </div>
    </div>
  )
}
