/**
 * One user message: bubble (markdown), attachment chips, inline edit form and the action row.
 *
 * Role: markup of the vendor `ChatWorkspace` user branch (classes unchanged so the look matches the
 * web chat). Editing is controlled by the parent (`editing`), which forks the conversation on save;
 * the last message can also be sent again in place ("reload").
 * Used by: `MessageList`.
 */
import { Paperclip, Pencil, RotateCw } from 'lucide-react'
import { memo, useState } from 'react'

import { BranchNavigator } from '@/chat/components/BranchNavigator'
import { UserMarkdown, type MarkdownLinkRenderer } from '@/chat/components/ChatMarkdown'
import { MessageActions } from '@/chat/components/MessageActions'
import { formatTextWithCitations, type ChatMessage } from '@/chat/lib/chat-message'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { formatMessageTime } from '@/lib/format-turn-time'

type Props = {
  message: ChatMessage
  /** This is the last user message (its actions stay visible). */
  isLast: boolean
  /** A turn is running: edit/branch controls are hidden. */
  streaming: boolean
  editing: boolean
  renderMarkdownLink: MarkdownLinkRenderer
  onStartEdit: (m: ChatMessage) => void
  onCancelEdit: () => void
  /** Save the edit: the parent forks the chat and runs the turn on the new branch. */
  onSaveEdit: (messageId: string, text: string) => void
  /** Send this message again in the same chat (offered on the last user message only). */
  onResend: () => void
  onNavigateBranch: (conversationId: string) => void
  /**
   * Opens an attachment in the right dock's file preview. Optional: without it the chips are
   * plain labels (e.g. surfaces that have no dock).
   */
  onOpenAttachment?: (relativePath: string) => void
}

/** Short type label of an attachment chip ("png" from "image/png"). */
function mimeLabel(mime: string): string {
  return mime.split('/')[1] || mime
}

/** Inline edit form (Enter saves, Shift+Enter newline), shown in place of the bubble content. */
function EditForm({
  initial,
  streaming,
  onCancel,
  onSave,
}: {
  initial: string
  streaming: boolean
  onCancel: () => void
  onSave: (text: string) => void
}) {
  const t = useT()
  const [value, setValue] = useState(initial)
  return (
    <div className="flex flex-col gap-3">
      <div className="relative flex flex-col rounded-[24px] border border-border/50 bg-card/60 p-2 shadow-sm backdrop-blur-xl focus-within:ring-1 focus-within:ring-border/80 hover:border-border/80 transition-colors">
        <textarea
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              if (value.trim() && !streaming) onSave(value)
            }
          }}
          placeholder={t('chat.edit.placeholder')}
          className="focus-ring chat-font min-h-[80px] flex-1 w-full resize-none rounded-[20px] border-0 bg-transparent px-4 py-3 text-foreground placeholder:text-muted-foreground focus-visible:ring-0"
        />
      </div>
      <div className="flex justify-end gap-2 text-xs">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-lg border border-border/60 bg-muted/10 px-3 py-1.5 text-muted-foreground hover:bg-muted/40 hover:text-foreground transition-all duration-200"
        >
          {t('btn.cancel')}
        </button>
        <button
          type="button"
          disabled={!value.trim() || streaming}
          onClick={() => onSave(value)}
          className="rounded-lg bg-primary px-3 py-1.5 text-primary-foreground hover:bg-primary/90 transition-all duration-200 disabled:opacity-50"
        >
          {t('chat.edit.save_send')}
        </button>
      </div>
    </div>
  )
}

/** Bubble + action row of a user message (the wrapper with the gap classes is in `MessageList`). */
export const UserMessage = memo(function UserMessage({
  message: m,
  isLast,
  streaming,
  editing,
  renderMarkdownLink,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onResend,
  onNavigateBranch,
  onOpenAttachment,
}: Props) {
  const t = useT()
  const hasBranches = Boolean(m.branches && m.branches.total > 1)
  return (
    <>
      <div
        className={cn(
          'w-full px-5 chat-font ml-auto max-w-[min(92%,42rem)] sm:max-w-[min(70%,42rem)] rounded-3xl text-foreground [&_a]:text-foreground [&_code]:bg-background [&_code]:text-foreground',
          editing
            ? 'bg-transparent p-0'
            : 'border border-border/60 bg-muted/60 dark:bg-muted/80 dark:border-border py-3 px-4 shadow-2xs',
        )}
      >
        {m.attachments && m.attachments.length > 0 ? (
          <div className="mb-3 flex flex-wrap gap-2">
            {/* Chips are buttons when the dock can preview them (opens the file tab). */}
            {m.attachments.map((a) => {
              const ChipTag = onOpenAttachment && a.relative_path ? 'button' : 'span'
              return (
                <ChipTag
                  key={a.relative_path}
                  {...(ChipTag === 'button'
                    ? { type: 'button' as const, onClick: () => onOpenAttachment?.(a.relative_path), title: t('dock.file.open_preview') }
                    : {})}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-xl bg-background/40 px-3 py-1.5 text-xs text-foreground/90 border border-border/40 shadow-sm',
                    ChipTag === 'button' && 'cursor-pointer transition-colors hover:bg-background/80 hover:border-border',
                  )}
                >
                  <Paperclip size={13} className="text-muted-foreground" />
                  <span className="font-medium truncate max-w-[200px]">{a.original_name || a.relative_path}</span>
                  {a.mime ? (
                    <span className="text-[0.714em] text-muted-foreground uppercase px-1.5 py-0.5 bg-muted/50 rounded">
                      {mimeLabel(a.mime)}
                    </span>
                  ) : null}
                </ChipTag>
              )
            })}
          </div>
        ) : null}
        {editing ? (
          <EditForm
            initial={m.content}
            streaming={streaming}
            onCancel={onCancelEdit}
            onSave={(text) => onSaveEdit(m.id, text)}
          />
        ) : (
          <div className="prose-chat">
            <UserMarkdown
              content={m.content.trim()}
              renderMarkdownLink={renderMarkdownLink}
              formatTextWithCitations={formatTextWithCitations}
            />
          </div>
        )}
      </div>

      {!editing ? (
        <div
          className={cn(
            'mt-1 flex items-center justify-end gap-2 pr-2 select-none transition-opacity duration-150',
            isLast || hasBranches
              ? 'opacity-100'
              : 'opacity-100 lg:opacity-0 lg:group-hover/message:opacity-100 lg:group-focus-within/message:opacity-100 focus-within:opacity-100',
          )}
        >
          {!streaming ? (
            <div className="flex items-center gap-1.5">
              {hasBranches && m.branches ? (
                <BranchNavigator
                  branches={m.branches}
                  onNavigateBranch={onNavigateBranch}
                  disabled={streaming}
                  className="mr-0.5"
                />
              ) : null}
              {!m.archived ? (
                <button
                  type="button"
                  onClick={() => onStartEdit(m)}
                  className="inline-flex items-center gap-1 rounded-lg p-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
                  title={t('chat.edit.tooltip')}
                >
                  <Pencil size={14} aria-hidden />
                </button>
              ) : null}
              {/* Only the last message: resending an older one would delete the exchanges after it. */}
              {isLast && !m.archived ? (
                <button
                  type="button"
                  onClick={onResend}
                  className="inline-flex items-center gap-1 rounded-lg p-1.5 text-xs text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground"
                  title={t('chat.actions.resend')}
                  aria-label={t('chat.actions.resend')}
                >
                  <RotateCw size={14} aria-hidden />
                </button>
              ) : null}
              <MessageActions messageId={m.id} copyText={m.content} className="pr-1" pinned />
            </div>
          ) : null}
          {m.createdAt ? (
            <span className="text-[11px] font-medium tabular-nums text-muted-foreground/60">
              {formatMessageTime(m.createdAt)}
            </span>
          ) : null}
        </div>
      ) : null}
    </>
  )
})
