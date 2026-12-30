/**
 * The chat screen of the desktop app (`/c/:id`): transcript, live turn and composer.
 *
 * Role: replaces the vendor `ChatWorkspace` (6.6k lines) with a view that talks ONLY to the data
 * ports. It wires `useConversation` (stored transcript), `useChatTurn` (turn lifecycle through the
 * module-level turn store), the composer (settings, attachments, models, agents) and the message
 * actions (edit → branch, resend / regenerate, rating). Header and dock: the shell's default header already
 * shows the title / rename / dock toggle, so this view does not call `setHeader`; it fills the right
 * dock with `DockShell`.
 *
 * Side threads (`chat/side-thread/`): selecting a passage of an answer opens one in the dock, where it
 * answers next to this chat. A thread can also be opened here as a page: it then shows where it comes
 * from, and its answers cannot open further threads (one level only).
 *
 * Several chats can answer at the same time, up to a limit shared with the threads. Over it the turn is
 * refused: nothing changes in the transcript, and a notice says why and offers to try again.
 *
 * A chat opened from a project page sends its first message on its own (`chat/pending-first-message.ts`).
 * Desktop limits worth knowing: attachments are images, text files, PDFs and Office files; editing a message
 * re-sends only the new text, without attachments; resend / regenerate delete the last exchange
 * from the stored transcript and ask again (pi is rewound by `data/adapters/pi/session-sync.ts`).
 * Used by: `App` (route `/c/:id`, mounted with `key={id}` so each chat starts from clean state).
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { ChatDragDrop } from '@/chat/components/ChatDragDrop'
import { ChatEmptyState } from '@/chat/components/ChatEmptyState'
import { Composer } from '@/chat/components/Composer'
import { MessageList } from '@/chat/components/MessageList'
import { setSessionDownloadUrlResolver, setSessionOpenFileHandler, setSessionSaveCopyHandler } from '@/chat/api-shim'
import type { ChatMessage } from '@/chat/lib/chat-message'
import { keepFirstQuestion, settleTurn, type RefusedTurn } from '@/chat/lib/refused-turn'
import { thinkingLevelFor } from '@/chat/lib/composer-settings'
import { resendAttachments } from '@/chat/lib/resend-attachments'
import { useChatTurn } from '@/chat/useChatTurn'
import { storedContext } from '@/chat/lib/context-usage'
import { useComposerAttachments, type ComposerAttachments } from '@/chat/useComposerAttachments'
import { useChatAgent } from '@/chat/useChatAgent'
import { useChatModels } from '@/chat/useChatModels'
import { resolveModel } from '@/chat/lib/model-groups'
import { useChatPermissions } from '@/chat/useChatPermissions'
import { useComposerSettings } from '@/chat/useComposerSettings'
import { useConversation } from '@/chat/useConversation'
import { useFeed } from '@/chat/lib/use-feed'
import { attachTurnOutputFiles } from '@/chat/lib/turn-output-files'
import { takePendingFirstAttachments, takePendingFirstMessage } from '@/chat/pending-first-message'
import { pageStateKey, usePanelState } from '@/chat/side-thread/panel-state'
import { SelectionThreadPopover } from '@/chat/side-thread/SelectionThreadPopover'
import { ThreadBreadcrumb } from '@/chat/side-thread/ThreadBreadcrumb'
import { useSideThreadHighlights } from '@/chat/side-thread/use-side-thread-highlights'
import { useTextSelectionAnchor, type TextSelectionState } from '@/chat/side-thread/use-text-selection-anchor'
import { useSideThreads } from '@/chat/side-thread/useSideThreads'
import { useData } from '@/data/data-context'
import { ConnectorApproval } from '@/chat/ConnectorApproval'
import { BrowserWaitNotice } from '@/dock/browser/BrowserWaitNotice'
import { DockShell } from '@/dock/DockShell'
import { SideThreadPanel } from '@/dock/SideThreadPanel'
import { dockArtifactItems } from '@/dock/dock-artifacts'
import { filesOfChat } from '@/dock/project-chat-files'
import type { ChatChunk } from '@/domain/sse/types'
import { useDockState } from '@/dock/useDockState'
import { PlanStatusCard } from '@/chat/components/PlanStatusCard'
import { endsPlanMode, usePlanState } from '@/dock/usePlanState'
import { useT } from '@/i18n/use-t'
import { toggleMessageRating, type MessageRating } from '@/lib/message-feedback'
import { PlanQuestionsDialog } from '@/dock/PlanQuestionsDialog'
import { answersMarkdown, type QuestionAnswer, type UserQuestion } from '@/domain/questions'
import { cn } from '@/lib/cn'
import { useRouter } from '@/router'
import { useShellActions } from '@/shell/shell-context'

/** Delay before the sidebar is refreshed after a send: the adapter stores the chat a moment later. */
const SIDEBAR_REFRESH_DELAY_MS = 400

/** The chat screen for `conversationId`. */
export function ChatView({ conversationId }: { conversationId: string }) {
  const t = useT()
  const router = useRouter()
  const { conversations, models: modelsPort, identity, files, chat } = useData()
  const { refreshThreads, setDock, setDockTab, setDockCloseHandler, setDockToggleHandler, clearChrome } = useShellActions()

  const convo = useConversation(conversationId)
  const { settings, update: updateSettings } = useComposerSettings(conversationId, convo.conversation, convo.loading)
  const attachments = useComposerAttachments(conversationId, files)
  // Cloud + local models; picking a stopped local model starts it first (see useChatModels).
  const chatModels = useChatModels(modelsPort)
  // The model really used (and shown in the chip): a stored pick that is no longer offered falls back.
  const activeModel = resolveModel(settings.model, chatModels.models)
  const agent = useChatAgent(conversationId, convo.conversation, !convo.loading && !convo.error)
  const permissions = useChatPermissions(conversationId)
  const [editingId, setEditingId] = useState<string | null>(null)
  // A resend was refused because an image of the message can no longer be read.
  const [resendFailed, setResendFailed] = useState(false)
  // A turn that found every pi process busy: it is offered again. Kept outside this view, because the
  // user leaves this chat to look at the ones that are answering.
  const { state: pageState, patch: patchPage } = usePanelState(pageStateKey(conversationId))
  const refused = pageState.failure
  const setRefused = useCallback((failure: RefusedTurn | null) => patchPage(() => ({ failure })), [patchPage])
  // Set while a resend, an edit or a retry prepares its turn: a second click must not run it twice.
  const resendingRef = useRef(false)
  // Dialog with the agent's questions about the plan (Plan Mode); reopened from the plan tab or card.
  const [planQuestionsOpen, setPlanQuestionsOpen] = useState(false)
  // Bumped on every send / chat open to force the list to jump to the newest message.
  const [scrollKey, setScrollKey] = useState(0)

  // Once a turn settles, re-read the stored transcript (the adapter persisted both messages).
  const turnApi = useChatTurn(conversationId, async (turn) => {
    let outcome = await settleTurn(turn, convo.reload, conversations)
    if (outcome) {
      outcome = await keepFirstQuestion(turn, outcome, conversations)
      if (outcome.action?.kind === 'regenerate') await convo.reload()
    }
    setRefused(outcome)
    refreshThreads()
    // The agent left questions while planning: ask them now that the plan is complete.
    if (turn.state.planState?.questions?.length) setPlanQuestionsOpen(true)
  })
  const { turn, streaming, send, stop } = turnApi
  const feed = useFeed(convo.messages, turn)

  // Plan Mode: latest plan snapshot of this chat (survives turns and reloads); its presence adds the Piano tab.
  const planApi = usePlanState(conversationId, convo.conversation, convo.loading)
  // Side threads of this chat; a thread cannot have its own.
  const isThread = Boolean(convo.conversation?.parent_conversation_id)
  const showThreadPanel = useCallback(() => setDockTab('thread'), [setDockTab])
  const sideThreads = useSideThreads(conversationId, showThreadPanel)
  // Project of the chat: the dock lists its folder in a tab of its own.
  const projectSlug = convo.conversation?.project_slug
  // Right dock state machine (Phase 5, Traccia A): tabs, file preview, auto-open gate, file list.
  const dockState = useDockState(conversationId, planApi.plan !== null, sideThreads.target !== null, Boolean(projectSlug))
  const { dockTab, notifyArtifactActivity, closeDock, openFilePreview, refreshFiles, sessionFiles } = dockState
  // Artifact rows derive from the same timelines the transcript renders (single source of truth).
  const dockArtifacts = useMemo(() => dockArtifactItems(feed.messages, feed.live), [feed])
  // Output files a turn produced through scripts (no write tool names them) get a card under that
  // answer, matched by modification time (chat/lib/turn-output-files.ts).
  const feedMessages = useMemo(() => attachTurnOutputFiles(feed.messages, sessionFiles), [feed.messages, sessionFiles])
  // A project chat lists the whole project folder: the artifacts tab only shows what this chat made.
  const chatFiles = useMemo(
    () => (projectSlug ? filesOfChat(sessionFiles, feedMessages, dockArtifacts) : sessionFiles),
    [projectSlug, sessionFiles, feedMessages, dockArtifacts],
  )
  // Re-list the chat files when a turn ends, so the files it just made show up as cards. Deferred
  // to a microtask: refreshFiles sets loading state (react-hooks/set-state-in-effect).
  useEffect(() => {
    if (!streaming) void Promise.resolve().then(() => refreshFiles())
  }, [streaming, refreshFiles])

  // Passages of the transcript: the selected one (offers a new thread) and those of existing threads.
  const [feedEl, setFeedEl] = useState<HTMLElement | null>(null)
  const { selection, dismiss: dismissSelection } = useTextSelectionAnchor(
    feedEl,
    !convo.loading && !convo.error && !isThread,
  )
  const { target: threadTarget, openThread, openSelection, ensureThread } = sideThreads
  const shownThreadId = threadTarget?.kind === 'thread' ? threadTarget.thread.id : null
  const { missing: missingPassages, revealThread } = useSideThreadHighlights({
    container: feedEl,
    threads: sideThreads.threads,
    activeThreadId: dockTab === 'thread' ? shownThreadId : null,
    onOpen: openThread,
  })
  const handleOpenSelection = useCallback(
    (passage: TextSelectionState) => {
      dismissSelection()
      openSelection(passage)
    },
    [dismissSelection, openSelection],
  )
  /** Chip under an answer: open the latest thread; the panel lists the others. */
  const handleOpenThreads = useCallback(
    (messageId: string) => {
      const latest = sideThreads.byMessage.get(messageId)?.at(-1)
      if (latest) openThread(latest.id)
    },
    [sideThreads.byMessage, openThread],
  )

  // A thread always answers with the current settings of this chat.
  const threadSettings = useMemo(
    () => ({
      model: activeModel ?? undefined,
      thinking: thinkingLevelFor(settings.thinkingEnabled, settings.effort),
      profileSlug: agent.active?.slug,
    }),
    [activeModel, settings.thinkingEnabled, settings.effort, agent.active?.slug],
  )
  // Memoized like every prop of the dock: a new element per render would refill the dock forever.
  const threadPanel = useMemo(() => {
    if (!threadTarget) return null
    const thread = threadTarget.kind === 'thread' ? threadTarget.thread : null
    return (
      <SideThreadPanel
        key={thread?.id ?? `draft:${sideThreads.focusKey}`}
        target={threadTarget}
        threads={sideThreads.threads}
        settings={threadSettings}
        ensureThread={ensureThread}
        passageMissing={thread !== null && missingPassages.has(thread.id)}
        onRevealPassage={() => {
          if (thread) revealThread(thread.id)
          // A draft has no painted passage yet: go to its message.
          else if (threadTarget.kind === 'draft')
            feedEl
              ?.querySelector(`[data-message-id="${CSS.escape(threadTarget.messageId)}"]`)
              ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
        }}
        onSelectThread={openThread}
        focusKey={sideThreads.focusKey}
        toolsView={settings.toolsView}
        onOpenFile={openFilePreview}
      />
    )
  }, [
    threadTarget,
    sideThreads.focusKey,
    sideThreads.threads,
    threadSettings,
    ensureThread,
    missingPassages,
    revealThread,
    feedEl,
    openThread,
    settings.toolsView,
    openFilePreview,
  ])

  // Leaving the chat (or switching conversation, since ChatView is keyed by id): drop the panel and
  // the handlers so the shell header falls back to its default.
  useLayoutEffect(
    () => () => {
      setDockCloseHandler(null)
      setDockToggleHandler(null)
      clearChrome()
    },
    [setDockCloseHandler, setDockToggleHandler, clearChrome],
  )

  // Generated-file links (Timeline cards) resolve through the files port; null while the shell has not
  // primed the chat folder (nothing listed or uploaded yet) and in the browser fallback (cards then
  // render without a download link).
  useEffect(() => {
    setSessionDownloadUrlResolver((convId, relPath) => files.downloadUrl(convId, relPath))
    // "Scarica" in the chat saves through the native dialog (the WebView ignores download links).
    setSessionSaveCopyHandler(files.saveCopy)
    setSessionOpenFileHandler(files.openExternal)
    return () => {
      setSessionDownloadUrlResolver(null)
      setSessionSaveCopyHandler(null)
      setSessionOpenFileHandler(null)
    }
  }, [files])

  /**
   * Feed plan chunks (from a turn or from `planCommand`) to the plan state. Only a finished plan puts
   * the chip back on Normale (see `endsPlanMode` for why a cleared plan must not); discarding resets the
   * mode explicitly in `onDiscard`.
   */
  const applyPlanChunks = useCallback(
    (chunks: ChatChunk | ChatChunk[]) => {
      const snapshot = planApi.ingest(chunks)
      if (endsPlanMode(snapshot)) updateSettings({ agentMode: 'normal' })
    },
    [planApi, updateSettings],
  )

  /** Start a turn with the current model / thinking settings. */
  const startTurn = useCallback(
    (
      prompt: string,
      extra: {
        userMessageId?: string
        attachments?: ReturnType<ComposerAttachments['forTurn']>
        /** Approved plan steps: this turn runs the plan (Esegui piano). */
        planExecute?: { text: string }[]
        /** Mode of this turn when it must not follow the chip. */
        agentMode?: 'plan'
      } = {},
      targetConversationId?: string,
    ) => {
      void send(
        {
          prompt,
          attachments: extra.attachments?.attachments,
          images: extra.attachments?.images,
          model: activeModel ?? undefined,
          thinking: thinkingLevelFor(settings.thinkingEnabled, settings.effort),
          userMessageId: extra.userMessageId,
          agentMode: extra.agentMode ?? settings.agentMode,
          planExecute: extra.planExecute,
        },
        targetConversationId,
        // Dock auto-open gate sees every chunk of this turn (docs/piano-fase-5-dock.md T1); the plan
        // state sees the plan snapshots, but only of this chat (a fork's turn belongs to another chat).
        (chunk) => {
          notifyArtifactActivity(chunk)
          if (!targetConversationId || targetConversationId === conversationId) applyPlanChunks(chunk)
        },
      )
      // The conversation row appears when the adapter stores the first message.
      window.setTimeout(refreshThreads, SIDEBAR_REFRESH_DELAY_MS)
    },
    [send, settings, activeModel, refreshThreads, notifyArtifactActivity, conversationId, applyPlanChunks],
  )

  const handleSend = useCallback(
    (text: string, parked?: ReturnType<ComposerAttachments['forTurn']>) => {
      const prompt = text.trim()
      if (!prompt || streaming) return
      // `parked` = attachments chosen in the project composer before this chat was opened.
      const forTurn = parked ?? attachments.forTurn()
      attachments.clear()
      setResendFailed(false)
      setRefused(null)
      setScrollKey((k) => k + 1)
      startTurn(prompt, { attachments: forTurn })
    },
    [attachments, startTurn, streaming, setRefused],
  )

  /** "Esegui piano": run a turn that fixes the (possibly hand-edited) steps and executes them. */
  const executePlan = useCallback(
    (steps: { text: string }[]) => {
      if (streaming) return
      setRefused(null)
      setScrollKey((k) => k + 1)
      startTurn(t('plan.execute_prompt'), { planExecute: steps })
    },
    [streaming, startTurn, t, setRefused],
  )

  /**
   * Answers to the agent's questions about the plan: a message in plan mode, so the agent revises the
   * plan before the user approves it. The mode is forced because the chip may have been moved meanwhile.
   */
  const answerPlanQuestions = useCallback(
    (questions: UserQuestion[], answers: QuestionAnswer[]) => {
      if (streaming) return
      setRefused(null)
      setPlanQuestionsOpen(false)
      updateSettings({ agentMode: 'plan' })
      setScrollKey((k) => k + 1)
      startTurn(`${t('desktop.questions.plan_message')}\n\n${answersMarkdown(questions, answers)}`, { agentMode: 'plan' })
    },
    [streaming, startTurn, t, updateSettings, setRefused],
  )
  const openPlanQuestions = useCallback(() => setPlanQuestionsOpen(true), [])

  /** Plan panel actions. `savePlan`/`discardPlan` reject with `plan_busy` while a turn runs (shown by the panel). */
  const planProps = useMemo(
    () => ({
      state: planApi.plan,
      busy: streaming,
      actions: {
        onSave: async (steps: { text: string; completed?: boolean }[]) => {
          applyPlanChunks(await chat.planCommand(conversationId, { type: 'update', steps }))
        },
        onDiscard: async () => {
          const chunks = await chat.planCommand(conversationId, { type: 'discard' })
          // Make sure the plan is gone even if the extension's "cleared" widget did not reach us.
          applyPlanChunks(
            chunks.some((c) => c.type === 'plan_execution')
              ? chunks
              : [{ type: 'plan_execution', mode: 'normal', status: 'none', steps: [], revision: 0 }],
          )
          // Discarding ends Plan Mode: the extension is already back to `normal` after `discard`.
          updateSettings({ agentMode: 'normal' })
          closeDock()
        },
        onExecute: executePlan,
        onAnswer: openPlanQuestions,
        onContinue: closeDock,
        onClose: closeDock,
      },
    }),
    [planApi.plan, streaming, chat, conversationId, applyPlanChunks, executePlan, openPlanQuestions, closeDock, updateSettings],
  )

  // Fill the shell dock slot and register the header toggle / close handlers. Layout effect so the
  // chrome is painted before the first frame (no flash of a closed dock when opening a chat).
  // No cleanup here: resetting the chrome on every refill would close the dock and re-trigger this
  // effect in a loop; the reset lives in the unmount-only effect below.
  useLayoutEffect(() => {
    setDock(
      <DockShell
        state={dockState}
        artifacts={dockArtifacts}
        chatFiles={chatFiles}
        projectSlug={projectSlug}
        conversationId={conversationId}
        plan={planProps}
        threadPanel={threadPanel}
      />,
    )
    setDockCloseHandler(dockState.closeDock)
    setDockToggleHandler(dockState.toggleDock)
  }, [dockState, dockArtifacts, chatFiles, projectSlug, conversationId, planProps, threadPanel, setDock, setDockCloseHandler, setDockToggleHandler])

  // First message parked by another screen (the project page's "start a chat" box): send it once the
  // empty chat is ready, i.e. its row and the model list are loaded, so the turn uses the chat's
  // own model and agent. Taking the message removes it, so a re-render or remount cannot send it twice.
  const pendingReady = !convo.loading && !convo.error && convo.messages.length === 0 && !streaming && !chatModels.loading
  useEffect(() => {
    if (!pendingReady) return
    const text = takePendingFirstMessage(conversationId)
    const parked = takePendingFirstAttachments(conversationId)
    // Sending is the effect's purpose (an external one-shot hand-off from sessionStorage), not derived
    // state: the setState calls inside handleSend are the turn starting.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (text) handleSend(text, parked ?? undefined)
  }, [pendingReady, conversationId, handleSend])

  /**
   * Edit a user message = branch: fork the chat before it with the new text, open the branch and
   * run the turn there. The adapter's user upsert is idempotent on `forkRes.message_id`.
   * With no pi process free nothing is created: a branch with a question and no answer is no use.
   */
  const handleSaveEdit = useCallback(
    async (messageId: string, text: string) => {
      const newText = text.trim()
      setEditingId(null)
      if (!newText || streaming || resendingRef.current) return
      resendingRef.current = true
      try {
        // No id: the turn runs in the branch, a normal chat that does not exist yet.
        const busy = await chat.busyReason()
        if (busy !== null) {
          setRefused({ error: busy, input: newText, action: { kind: 'edit', messageId } })
          return
        }
        setRefused(null)
        const idx = convo.messages.findIndex((m) => m.id === messageId)
        // Optimistic: the old branch visibly ends before the edited message while the fork is made.
        if (idx >= 0) convo.setMessages((prev) => prev.slice(0, idx))
        const res = await conversations.fork(conversationId, messageId, newText)
        // Start the turn first so the new view mounts with the live record already in the store.
        startTurn(newText, { userMessageId: res.message_id }, res.conversation_id)
        router.push(`/c/${res.conversation_id}`)
        refreshThreads()
      } catch {
        // Fork failed: restore the stored transcript.
        void convo.reload()
      } finally {
        resendingRef.current = false
      }
    },
    [chat, conversations, conversationId, convo, refreshThreads, router, setRefused, startTurn, streaming],
  )

  /**
   * Send the last user message again, with its attachments: drop the last exchange from the
   * transcript and ask again, in this chat (no branch). Used by "reload" under the message and by
   * "regenerate" under the answer. With no pi process free the exchange stays as it is.
   */
  const handleRegenerate = useCallback(async () => {
    if (streaming || resendingRef.current) return
    const list = convo.messages
    let lastUser = -1
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i]!.role === 'user') {
        lastUser = i
        break
      }
    }
    if (lastUser < 0) return
    const { content: prompt, attachments: refs } = list[lastUser]!
    const doomed = list.slice(lastUser)
    resendingRef.current = true
    setResendFailed(false)
    try {
      // Before deleting anything: a refused turn must not cost the user the answer they have.
      const busy = await chat.busyReason(conversationId)
      if (busy !== null) {
        setRefused({ error: busy, input: prompt, action: { kind: 'regenerate' } })
        return
      }
      setRefused(null)
      // Read the image bytes before deleting anything: if one is gone the chat must stay as it is.
      let forTurn: Awaited<ReturnType<typeof resendAttachments>>
      try {
        forTurn = await resendAttachments(conversationId, refs, files)
      } catch {
        setResendFailed(true)
        return
      }
      convo.setMessages((prev) => prev.slice(0, lastUser))
      try {
        // Assistant first, so a failure in between never leaves an answer without its question.
        for (const m of [...doomed].reverse()) await conversations.deleteMessage(conversationId, m.id)
      } catch {
        void convo.reload()
        return
      }
      setScrollKey((k) => k + 1)
      startTurn(prompt, { attachments: forTurn })
    } finally {
      resendingRef.current = false
    }
  }, [chat, conversations, conversationId, convo, files, setRefused, startTurn, streaming])

  /** "Try again" of the notice: repeat the refused action as it was, leaving the composer alone. */
  const handleRetry = useCallback(async () => {
    if (!refused || streaming || resendingRef.current) return
    const { input, action } = refused
    if (action?.kind === 'regenerate') return handleRegenerate()
    if (action?.kind === 'edit') return handleSaveEdit(action.messageId, input)
    resendingRef.current = true
    setResendFailed(false)
    try {
      let forTurn: Awaited<ReturnType<typeof resendAttachments>>
      try {
        forTurn = await resendAttachments(conversationId, action?.attachments, files)
      } catch {
        // The notice stays, so the text is not lost with the image.
        setResendFailed(true)
        return
      }
      setRefused(null)
      setScrollKey((k) => k + 1)
      startTurn(input, { attachments: forTurn, planExecute: action?.planExecute })
    } finally {
      resendingRef.current = false
    }
  }, [conversationId, files, handleRegenerate, handleSaveEdit, refused, setRefused, startTurn, streaming])

  const handleRate = useCallback(
    (messageId: string, rating: MessageRating | null) => {
      // `toggleMessageRating` stores the new state in localStorage; mirror it in the list.
      const next = rating === null ? null : toggleMessageRating(messageId, rating)
      convo.setMessages((prev) => prev.map((m: ChatMessage) => (m.id === messageId ? { ...m, rating: next } : m)))
    },
    [convo],
  )

  // Never for a thread: even an empty one shows the passage it comes from.
  const showEmptyState = !isThread && !convo.loading && !convo.error && feed.messages.length === 0 && !feed.live
  const composer = (
    <Composer
      streaming={streaming}
      settings={{ ...settings, model: activeModel }}
      onSettingsChange={updateSettings}
      models={chatModels.models}
      modelsLoading={chatModels.loading}
      startingModelSlug={chatModels.startingSlug}
      modelError={chatModels.error ?? chatModels.piError}
      onChooseModel={chatModels.choose}
      agent={agent}
      permissions={permissions}
      contextBudget={turn?.state.contextBudget ?? storedContext(convo.conversation?.metadata)}
      attachments={attachments}
      onSend={(text) => handleSend(text)}
      onStop={() => void stop()}
    />
  )

  // Problems of the last send, above the composer. Shown in an empty chat too: the first question of a
  // new chat is the one most likely to find every process busy.
  const notices = (
    <>
      {resendFailed ? (
        <p role="alert" className="mb-2 w-full rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          {t('chat.actions.resend_attachment_error')}
        </p>
      ) : null}
      {refused ? (
        <div role="alert" className="mb-2 w-full rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          <p className="break-words">{t('sideThread.panel.error', { msg: refused.error })}</p>
          <div className="mt-1 flex gap-3">
            <button type="button" onClick={() => void handleRetry()} className="focus-ring rounded font-semibold underline-offset-2 hover:underline">
              {t('sideThread.panel.retry')}
            </button>
            <button type="button" onClick={() => setRefused(null)} className="focus-ring rounded underline-offset-2 hover:underline">
              {t('sideThread.panel.dismiss')}
            </button>
          </div>
        </div>
      ) : null}
    </>
  )

  return (
    <ChatDragDrop onFilesDropped={attachments.add}>
      <div
        id="chat-pane"
        className={cn(
          'relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden transition-colors duration-500',
          showEmptyState &&
            'bg-[radial-gradient(ellipse_80%_60%_at_50%_38%,color-mix(in_srgb,var(--color-rose-600)_12%,transparent),color-mix(in_srgb,var(--color-rose-800)_4%,transparent)_45%,transparent_75%)] dark:bg-[radial-gradient(ellipse_80%_60%_at_50%_38%,color-mix(in_srgb,var(--color-rose-600)_18%,transparent),color-mix(in_srgb,var(--color-rose-800)_6%,transparent)_48%,transparent_80%)]',
        )}
      >
        {showEmptyState ? (
          <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 animate-in flex-col items-center justify-center px-4 py-8 duration-300 fade-in-0 sm:py-12">
            <div className="flex w-full -translate-y-4 flex-col items-center gap-6 sm:-translate-y-8 sm:gap-8">
              <ChatEmptyState
                profileName={agent.active?.name}
                userDisplayName={identity.currentUser().display_name}
              />
              <div className="w-full">
                {/* Also here: another chat may be waiting for the user while they start a new one. */}
                <BrowserWaitNotice conversationId={conversationId} />
                {notices}
                {composer}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
            {convo.error ? (
              <div
                role="alert"
                className="mx-auto mt-4 w-full max-w-3xl rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive"
              >
                {t('chat.history_load_error')}
              </div>
            ) : null}
            <MessageList
              conversationId={conversationId}
              messages={feedMessages}
              sessionFiles={sessionFiles}
              turn={feed.live}
              streaming={streaming}
              toolsView={settings.toolsView}
              editingMessageId={editingId}
              scrollKey={scrollKey}
              onStartEdit={(m) => setEditingId(m.id)}
              onCancelEdit={() => setEditingId(null)}
              onSaveEdit={(id, text) => void handleSaveEdit(id, text)}
              onNavigateBranch={(id) => router.push(`/c/${id}`)}
              onRate={handleRate}
              onRegenerate={() => void handleRegenerate()}
              header={
                convo.conversation?.parent_conversation_id ? (
                  <ThreadBreadcrumb
                    threadId={conversationId}
                    parentId={convo.conversation.parent_conversation_id}
                    parentTitle={convo.conversation.parent_title}
                    quote={convo.conversation.anchor?.quote}
                  />
                ) : null
              }
              threadCount={(id) => sideThreads.byMessage.get(id)?.length ?? 0}
              onOpenThreads={handleOpenThreads}
              onContainer={setFeedEl}
              // Clicking a generated-file card opens it in the dock's file tab (Phase 5).
              onOpenFile={openFilePreview}
            />
            <div className="relative z-20 min-w-0 shrink-0 bg-transparent p-3 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:p-4 sm:pb-6">
              <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col items-center">
                {/* The agent waits for the user in the browser (sign-in, CAPTCHA, user in control). */}
                <BrowserWaitNotice conversationId={conversationId} />
                {/* A connected service (Gmail) asks the user to approve what the agent is about to do. */}
                <ConnectorApproval />
                {notices}
                {/* Plan Mode: proposed/running plan summary with a shortcut to the dock's Piano tab. */}
                <PlanStatusCard plan={dockTab === 'plan' ? null : planApi.plan} onOpen={() => dockState.openTab('plan')} onAnswer={openPlanQuestions} busy={streaming} />
                {composer}
              </div>
            </div>
          </div>
        )}
      </div>
      {planApi.plan?.questions ? (
        <PlanQuestionsDialog
          key={planApi.plan.revision}
          open={planQuestionsOpen && !streaming}
          questions={planApi.plan.questions}
          onClose={() => setPlanQuestionsOpen(false)}
          onSubmit={(answers) => answerPlanQuestions(planApi.plan!.questions!, answers)}
        />
      ) : null}
      {selection ? <SelectionThreadPopover selection={selection} onOpen={handleOpenSelection} /> : null}
    </ChatDragDrop>
  )
}
