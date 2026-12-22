/**
 * Permission choices of the composer: how much the agent may do without asking in this chat. Plugins follow the
 * same mode; one that must be stricter or looser is set on its own page (`screens/plugins/PluginPermission.tsx`).
 *
 * Role: the content of the "Permissions" entry of the composer's "+" menu. It shows and changes the mode kept
 * by `useChatPermissions`. Full access needs a second click (it is the only mode that can touch anything on
 * the computer unseen); the "+" button itself turns amber while it is on, see `Composer`. Folders are not
 * managed here: the user attaches them from the same "+" menu, and attaching one is what enables it.
 * Used by: `Composer`.
 */
import { useState } from 'react'
import { Check, ShieldAlert, ShieldCheck, ShieldQuestion, type LucideIcon } from 'lucide-react'

import type { ChatPermissionsState } from '@/chat/useChatPermissions'
import { PERMISSION_MODES, type PermissionMode } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'

/** Icon of each mode; also used by `Composer` for the entry and the "+" button. */
export const PERMISSION_MODE_ICON: Record<PermissionMode, LucideIcon> = {
  ask: ShieldQuestion,
  auto: ShieldCheck,
  full: ShieldAlert,
}

const SMALL_BUTTON =
  'focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-[0.72rem] font-medium text-foreground transition-colors hover:bg-muted'

/**
 * The three modes as selectable rows, plus the confirmation of full access. Renders nothing until the
 * permissions are read.
 *
 * @param state permissions of the chat (mode and the action that changes it).
 * @param onDone called once a mode has been applied, so the parent can close the "+" menu.
 */
export function PermissionModeChoices({ state, onDone }: { state: ChatPermissionsState; onDone: () => void }) {
  const t = useT()
  /** Full access was picked and waits for the second click. */
  const [confirming, setConfirming] = useState(false)

  const { permissions } = state
  if (!permissions) return null
  const { mode } = permissions

  const pick = (next: PermissionMode) => {
    if (next === 'full' && mode !== 'full') {
      setConfirming(true)
      return
    }
    if (next !== mode) state.setMode(next)
    setConfirming(false)
    onDone()
  }

  return (
    // No scrolling: the "+" menu opens this one wider and lower (`MenuEntry` `wide` / `lowered`) so it fits whole.
    <div className="space-y-0.5" role="group" aria-label={t('desktop.permissions.title')}>
      {PERMISSION_MODES.map((option) => {
        const Icon = PERMISSION_MODE_ICON[option]
        const selected = option === mode
        return (
          <button
            key={option}
            type="button"
            aria-pressed={selected}
            onClick={() => pick(option)}
            className={cn(
              'flex w-full items-start gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-medium transition-colors',
              selected ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
            )}
          >
            <Icon
              size={14}
              className={cn('mt-0.5 shrink-0', option === 'full' && 'text-amber-600 dark:text-amber-400')}
              aria-hidden
            />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{t(`desktop.permissions.modes.${option}.name`)}</span>
              <span className="text-[0.68rem] font-normal leading-snug text-muted-foreground/75">
                {t(`desktop.permissions.modes.${option}.description`)}
              </span>
            </span>
            {selected ? <Check size={12} className="ml-1 mt-0.5 shrink-0 text-primary" aria-hidden /> : null}
          </button>
        )
      })}
      {confirming ? (
        <div role="alert" className="mt-1 rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-[0.72rem] leading-snug">
          <p className="text-foreground">{t('desktop.permissions.confirmFull')}</p>
          <div className="mt-2 flex justify-end gap-1.5">
            <button type="button" className={SMALL_BUTTON} onClick={() => setConfirming(false)}>
              {t('desktop.permissions.cancel')}
            </button>
            <button
              type="button"
              onClick={() => {
                state.setMode('full')
                setConfirming(false)
                onDone()
              }}
              className="focus-ring cursor-pointer rounded-lg bg-amber-600 px-2 py-1 text-[0.72rem] font-semibold text-white transition-colors hover:bg-amber-700"
            >
              {t('desktop.permissions.enableFull')}
            </button>
          </div>
        </div>
      ) : null}
      <p className="border-t border-border/45 px-2.5 pt-1.5 text-[0.65rem] leading-snug text-muted-foreground">
        {t('desktop.permissions.limits')}
      </p>
    </div>
  )
}
