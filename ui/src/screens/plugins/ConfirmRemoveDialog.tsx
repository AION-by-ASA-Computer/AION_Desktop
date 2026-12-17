/**
 * Confirmation before removing something that cannot be undone: an imported plugin or a personal skill.
 *
 * Role: same look as `screens/agents/DeleteAgentDialog.tsx`, with the explanation passed in by the caller
 * (which knows how many agents use the item). The caller owns the actual removal.
 * Used by: `PluginsPage`.
 */
import { AlertTriangle, Loader2, Trash2 } from 'lucide-react'

import { ModalShell, secondaryBtn } from '@/components/ui/ModalShell'
import { useT } from '@/i18n/use-t'

export function ConfirmRemoveDialog({
  title,
  subtitle,
  description,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  title: string
  subtitle: string
  /** What will happen, e.g. "3 agents lose it". */
  description: string
  confirmLabel: string
  /** The removal is running: buttons are disabled and the dialog cannot be closed. */
  busy: boolean
  /** Error of the last attempt, shown here because the page behind is covered. */
  error: string | null
  onConfirm: () => void
  onClose: () => void
}) {
  const t = useT()
  return (
    <ModalShell
      danger
      icon={<Trash2 className="h-5 w-5" aria-hidden />}
      title={title}
      subtitle={subtitle}
      closeLabel={t('myProfilesPage.cancel')}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <button type="button" onClick={onClose} disabled={busy} className={secondaryBtn}>
            {t('myProfilesPage.cancel')}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            className="flex cursor-pointer items-center gap-2 rounded-xl bg-destructive px-5 py-2 text-xs font-semibold text-destructive-foreground shadow-sm transition hover:bg-destructive/90 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Trash2 className="h-3.5 w-3.5" aria-hidden />}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="space-y-1.5 rounded-2xl border border-destructive/25 bg-destructive/10 p-4 text-xs leading-relaxed">
        <p className="flex items-center gap-2 font-bold text-destructive">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          {t('myProfilesPage.delete_warning')}
        </p>
        <p className="text-muted-foreground">{description}</p>
      </div>
      {error ? (
        <p role="alert" className="mt-4 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </ModalShell>
  )
}
