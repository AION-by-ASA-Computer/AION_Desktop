/**
 * Full-size editor of the project instructions (`<project folder>/.aion/SOUL.md`), opened from the
 * "Istruzioni" tab of the project side panel.
 *
 * Ported from AION_Agents chat-ui (`components/projects/SoulEditorDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: the read-only member view (one local user, who
 * always edits). The preview uses `SkillMarkdown` (safe Markdown without raw HTML, links or images)
 * instead of the vendor `SoulMarkdown`.
 *
 * The instructions are a real document (the agent reads them in every chat of the project), so they
 * get a document-sized dialog: a "Scrivi" tab with a large Markdown source editor and an "Anteprima"
 * tab rendered as a document. Character counter against `max_chars`, Ctrl/Cmd+S saves
 * (`projects.saveInstructions`, which the shell re-checks), closing with unsaved changes asks first.
 */
import { useEffect, useRef, useState } from 'react'
import { Eye, FileText, PencilLine, Save } from 'lucide-react'

import { ModalShell } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { SkillMarkdown } from '@/screens/plugins/SkillMarkdown'
import { dangerFilledBtn, primaryBtn, projectErrorText, secondaryBtn } from './project-ui'

type Tab = 'write' | 'preview'

/**
 * The editor of project `slug`. `initial` is the saved text when the dialog opens; `onSaved` gets the
 * stored text after each successful save.
 */
export function SoulEditorDialog({
  slug,
  initial,
  maxChars,
  onClose,
  onSaved,
}: {
  slug: string
  initial: string
  maxChars: number
  onClose: () => void
  onSaved: (content: string) => void
}) {
  const t = useT()
  const { projects } = useData()
  const [content, setContent] = useState(initial)
  const [saved, setSaved] = useState(initial)
  const [tab, setTab] = useState<Tab>('write')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const dirty = content !== saved
  const tooLong = content.length > maxChars

  // Closing never silently drops edits: with unsaved changes the footer asks first.
  const requestClose = () => {
    if (dirty) setConfirmDiscard(true)
    else onClose()
  }

  const save = async () => {
    if (busy || tooLong || !dirty) return
    setBusy(true)
    setError(null)
    try {
      const out = await projects.saveInstructions(slug, content)
      setSaved(out.content)
      setContent(out.content)
      onSaved(out.content)
    } catch (err) {
      setError(projectErrorText(err, t, maxChars))
    } finally {
      setBusy(false)
    }
  }

  // Keyboard: Ctrl/Cmd+S saves, Escape closes (through the unsaved-changes guard). A ref keeps the
  // listener stable while still calling the latest handlers.
  const handlers = useRef({ save, requestClose })
  useEffect(() => {
    handlers.current = { save, requestClose }
  })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void handlers.current.save()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        handlers.current.requestClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (tab === 'write') textareaRef.current?.focus()
  }, [tab])

  const tabs = (
    <div
      role="tablist"
      aria-label={t('projects_ws.instructions')}
      className="flex rounded-xl border border-border/80 bg-background p-0.5 dark:border-white/10 dark:bg-zinc-900"
    >
      {(
        [
          ['write', PencilLine, t('projects_ws.soul_tab_write')],
          ['preview', Eye, t('projects_ws.soul_tab_preview')],
        ] as const
      ).map(([id, Icon, label]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={tab === id}
          onClick={() => setTab(id)}
          className={cn(
            'focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-[10px] px-3 py-1.5 text-xs font-semibold transition',
            tab === id
              ? 'bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-900'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden />
          {label}
        </button>
      ))}
    </div>
  )

  const footer = confirmDiscard ? (
    <div className="flex w-full flex-wrap items-center justify-end gap-3">
      <p className="mr-auto text-xs font-medium text-foreground">{t('projects_ws.soul_discard_q')}</p>
      <button type="button" className={secondaryBtn} onClick={() => setConfirmDiscard(false)}>
        {t('projects_ws.soul_keep')}
      </button>
      <button type="button" className={dangerFilledBtn} onClick={onClose}>
        {t('projects_ws.soul_discard')}
      </button>
    </div>
  ) : (
    <div className="flex w-full flex-wrap items-center justify-end gap-3">
      <p className="mr-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className={cn('tabular-nums', tooLong && 'font-semibold text-destructive')}>
          {content.length.toLocaleString()} / {maxChars.toLocaleString()}
        </span>
        <span aria-live="polite" className={dirty ? 'text-amber-700 dark:text-amber-300' : undefined}>
          {dirty ? t('projects_ws.soul_unsaved') : t('projects_ws.soul_saved')}
        </span>
        <span className="hidden sm:inline">{t('projects_ws.soul_shortcut')}</span>
      </p>
      {error ? <p className="basis-full text-right text-xs text-destructive sm:basis-auto">{error}</p> : null}
      <button type="button" className={secondaryBtn} onClick={requestClose}>
        {t('btn.cancel')}
      </button>
      <button type="button" className={primaryBtn} disabled={busy || tooLong || !dirty} onClick={() => void save()}>
        <Save className="h-3.5 w-3.5" aria-hidden />
        {busy ? t('projects_ws.saving') : t('btn.save')}
      </button>
    </div>
  )

  return (
    <ModalShell
      full
      icon={<FileText className="h-5 w-5" aria-hidden />}
      title={t('projects_ws.instructions')}
      subtitle={t('projects_ws.soul_subtitle')}
      closeLabel={t('projects_ws.close')}
      onClose={requestClose}
      headerExtra={tabs}
      bodyClassName="flex flex-col"
      footer={footer}
    >
      {/* On narrow windows the tabs move from the header into the body. */}
      <div className="border-b border-border/60 px-4 py-2 sm:hidden dark:border-white/10">{tabs}</div>
      {tab === 'write' ? (
        <textarea
          ref={textareaRef}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          spellCheck
          placeholder={t('projects_ws.instructions_placeholder')}
          aria-label={t('projects_ws.instructions')}
          className="min-h-0 w-full flex-1 resize-none bg-transparent px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground/70 sm:px-10 sm:py-8"
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 sm:px-10 sm:py-8">
          {content.trim() ? (
            <div className="mx-auto max-w-[72ch]">
              <SkillMarkdown text={content} />
            </div>
          ) : (
            <p className="mx-auto max-w-[72ch] text-sm text-muted-foreground">{t('projects_ws.soul_preview_empty')}</p>
          )}
        </div>
      )}
    </ModalShell>
  )
}
