/**
 * The composer of the project page: the very same `Composer` used inside a chat (model, agent,
 * permissions, folders, attachments, thinking), used to start a new chat in the project.
 *
 * Role: the project page has no conversation yet, but every control of the composer (agent, permission
 * mode, attached folders, uploads, per-chat settings) works on a conversation id. So this component picks a
 * client-side id, opens an empty chat of the project with it (`projects.createConversation`, idempotent;
 * the chat stays out of the sidebar until it has a message) and wires the chat hooks to that id exactly as
 * `ChatView` does. On send it parks the text and the ready attachments (`pending-first-message`) and hands
 * the id to `onStarted`, which navigates to `/c/<id>`; `ChatView` then sends them as a normal first turn,
 * with the model, thinking level, agent and permissions chosen here (all stored on the chat).
 * Used by: `ProjectWorkspace`.
 */
import { useCallback, useEffect, useState } from 'react'

import { ChatDragDrop } from '@/chat/components/ChatDragDrop'
import { Composer } from '@/chat/components/Composer'
import { resolveModel } from '@/chat/lib/model-groups'
import { setPendingFirstAttachments, setPendingFirstMessage } from '@/chat/pending-first-message'
import { useChatAgent } from '@/chat/useChatAgent'
import { useChatModels } from '@/chat/useChatModels'
import { useChatPermissions } from '@/chat/useChatPermissions'
import { useComposerAttachments } from '@/chat/useComposerAttachments'
import { useComposerSettings } from '@/chat/useComposerSettings'
import { useConversation } from '@/chat/useConversation'
import { useData } from '@/data/data-context'
import type { Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { randomUUID } from '@/lib/uuid'
import { projectErrorText } from './project-ui'

type Props = {
  project: Project
  /** Shows (or clears, with null) an error banner of the page. */
  onError: (message: string | null) => void
  /** The chat was created and its first message parked: the page navigates to it. */
  onStarted: (id: string) => void
}

/**
 * Opens the draft chat in the project, then renders the composer bound to it. Nothing is shown while
 * the chat is being opened (a few milliseconds) or when the project folder is missing (the page's banner
 * explains why chats cannot start).
 */
export function ProjectComposer({ project, onError, onStarted }: Props) {
  const t = useT()
  const { projects } = useData()
  // One draft chat per mount of the page: the page is keyed by slug, so projects never share it.
  const [draftId] = useState(randomUUID)
  const [opened, setOpened] = useState(false)
  const slug = project.slug
  const missing = project.missing

  // Open the empty chat before the composer mounts: its hooks read and write the chat (agent, mode).
  useEffect(() => {
    if (missing) return
    let cancelled = false
    projects
      .createConversation(slug, draftId)
      .then(() => {
        if (!cancelled) setOpened(true)
      })
      .catch((err: unknown) => {
        if (!cancelled) onError(projectErrorText(err, t))
      })
    return () => {
      cancelled = true
    }
  }, [projects, slug, draftId, missing, onError, t])

  if (missing || !opened) return null
  return <ProjectComposerBody slug={slug} draftId={draftId} onError={onError} onStarted={onStarted} />
}

/** The composer proper, mounted once the draft chat exists (so the chat hooks find it). */
function ProjectComposerBody({
  slug,
  draftId,
  onError,
  onStarted,
}: {
  slug: string
  draftId: string
  onError: Props['onError']
  onStarted: Props['onStarted']
}) {
  const t = useT()
  const { projects, models: modelsPort, files } = useData()

  // Same wiring as `ChatView`, on the draft chat.
  const convo = useConversation(draftId)
  const { settings, update: updateSettings } = useComposerSettings(draftId, convo.conversation, convo.loading)
  const attachments = useComposerAttachments(draftId, files)
  const chatModels = useChatModels(modelsPort)
  const activeModel = resolveModel(settings.model, chatModels.models)
  const agent = useChatAgent(draftId, convo.conversation, !convo.loading && !convo.error)
  const permissions = useChatPermissions(draftId)

  /** Parks the first message with its attachments and moves to the chat, which sends it. */
  const handleSend = useCallback(
    async (text: string) => {
      const prompt = text.trim()
      if (!prompt) return
      onError(null)
      try {
        // Idempotent: makes sure the chat is still the project's before leaving the page.
        await projects.createConversation(slug, draftId)
        setPendingFirstMessage(draftId, prompt)
        setPendingFirstAttachments(draftId, attachments.forTurn())
        attachments.clear()
        onStarted(draftId)
      } catch (err) {
        onError(projectErrorText(err, t))
      }
    },
    [projects, slug, draftId, attachments, onError, onStarted, t],
  )

  return (
    <ChatDragDrop onFilesDropped={attachments.add}>
      <Composer
        streaming={false}
        settings={{ ...settings, model: activeModel }}
        onSettingsChange={updateSettings}
        models={chatModels.models}
        modelsLoading={chatModels.loading}
        startingModelSlug={chatModels.startingSlug}
        modelError={chatModels.error ?? chatModels.piError}
        onChooseModel={chatModels.choose}
        agent={agent}
        permissions={permissions}
        contextBudget={null}
        attachments={attachments}
        onSend={(text) => void handleSend(text)}
        // Nothing runs on this page, so there is nothing to stop.
        onStop={() => undefined}
        // The project page keeps the box clean: no "AION can make mistakes" line.
        hideFooterHint
        // Roomy starting box: at least three lines tall.
        minLines={3}
      />
    </ChatDragDrop>
  )
}
