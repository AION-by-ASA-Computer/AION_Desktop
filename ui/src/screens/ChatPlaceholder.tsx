/**
 * Placeholder for the chat view at `/c/:id` until Phase 4 ports the real one.
 *
 * Role: gives the shell a content area to render (so sidebar selection, new chat, delete of the
 * open chat and the header title can be exercised) without any message UI. Phase 4 replaces this
 * component with the chat workspace; the route stays the same.
 */
import { useConversationIdFromPath } from '@/shell/use-conversation-threads'
import { useT } from '@/i18n/use-t'

/** Empty chat area showing the conversation id it will host. */
export default function ChatPlaceholder() {
  const t = useT()
  const id = useConversationIdFromPath()
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 px-6 text-center text-muted-foreground">
      <p className="text-sm font-medium">{t('sidebar.new_conversation')}</p>
      <p className="font-mono text-xs opacity-70">{id}</p>
    </div>
  )
}
