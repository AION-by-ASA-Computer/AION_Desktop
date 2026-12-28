/**
 * Sends the system notifications of the chats: the agent finished, or waits for the user.
 *
 * Role: watches every running turn (`chat/turn-store.ts`, which keeps them whatever chat is open) and
 * the app-wide requests of the browser and of the connected services, decides whether the user would
 * miss them, and asks the shell to show a notification (`src-tauri/src/notifications.rs`, which skips
 * it while the window has the focus). A click on one comes back as an event and opens the chat.
 * Started once by `MainShell` through {@link useAgentNotifications}. Automation runs are not here:
 * they do not pass through the UI, the shell announces them by itself.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { useEffect } from 'react'

import { APPROVAL_EVENT, type ApprovalCard } from '@/chat/ConnectorApproval'
import { allTurns, runningConversationIds, subscribeTurns } from '@/chat/turn-store'
import type { ConversationsPort } from '@/data/conversations'
import { useData } from '@/data/data-context'
import { CONFIRM_EVENT, CONTROL_EVENT, type BrowserConfirm, type BrowserControl } from '@/dock/browser/control'
import type { ConversationSummary } from '@/domain/entities'
import { t } from '@/i18n/i18n-store'
import { getPathname, navigate } from '@/router/history'
import { getNotificationSettings } from './settings'
import { isDoneReason, turnNotices, type NoticeReason } from './turn-notice'

/** As in notifications.rs (`OPEN_EVENT`): the user clicked the notification of this chat. */
export const OPEN_EVENT = 'notification://open'

/** Arguments of the `notify_show` command. */
interface ShowArgs extends Record<string, unknown> {
  kind: 'done' | 'attention' | 'test'
  title: string
  body: string
  /** Label of the button, which does the same as clicking the notification. */
  action: string
  conversationId: string | null
  /** Send it also while the window has the focus. */
  evenIfFocused: boolean
}

const show = (args: ShowArgs) => invoke<boolean>('notify_show', args)

/** Id of the chat on screen, or null on the other pages. */
const openChatId = () => getPathname().match(/^\/c\/([^/]+)/)?.[1] ?? null

/**
 * Notifications already sent. Module level: a remount of the shell (or React's double effects in
 * development) must not announce the same thing twice.
 */
const sent = new Set<string>()

/** What the button says: to answer, or just to go and look. */
function actionFor(reason: NoticeReason, chatId: string | null): 'reply' | 'open_chat' | 'open_app' {
  if (chatId === null) return 'open_app'
  return reason === 'question' || reason === 'plan_questions' ? 'reply' : 'open_chat'
}

/** Sends one notification, if the user wants that kind. `chatId` null = not tied to a known chat. */
async function announce(conversations: Pick<ConversationsPort, 'get'>, reason: NoticeReason, chatId: string | null): Promise<void> {
  const done = isDoneReason(reason)
  const settings = getNotificationSettings()
  if (done ? !settings.done : !settings.attention) return
  const chat: ConversationSummary | null = chatId ? await conversations.get(chatId).catch(() => null) : null
  // A side thread shows next to its chat, so it is in view there too.
  const open = openChatId()
  // The requests without a chat show in whichever chat is open, so any chat page will do.
  const inView = open !== null && (chatId === null || open === chatId || open === chat?.parent_conversation_id)
  await show({
    kind: done ? 'done' : 'attention',
    title: chat?.title?.trim() || t('desktop.notifications.app'),
    body: t(`desktop.notifications.reason.${reason}`),
    action: t(`desktop.notifications.action.${actionFor(reason, chatId)}`),
    conversationId: chatId,
    // An answer that is ready can wait; an agent that waits goes on alone after a few minutes.
    evenIfFocused: !done && !inView,
  })
}

/** Starts watching; returns the function that stops. Does nothing outside the desktop app. */
export function startAgentNotifications(conversations: Pick<ConversationsPort, 'get'>): () => void {
  if (!isTauri()) return () => {}
  const once = (key: string, reason: NoticeReason, chatId: string | null) => {
    if (sent.has(key)) return
    sent.add(key)
    // A notification that cannot be shown is only a missed courtesy: the chat has the information.
    void announce(conversations, reason, chatId).catch((err: unknown) => console.warn('[notifications]', err))
  }
  const check = () => {
    for (const turn of allTurns()) {
      for (const notice of turnNotices(turn)) once(notice.key, notice.reason, turn.conversationId)
    }
  }
  check()
  const stopTurns = subscribeTurns(check)

  // These requests do not say which chat they come from: it is known only when a single one is working.
  const requester = () => {
    const running = runningConversationIds()
    return running.length === 1 ? running[0]! : null
  }
  let handoff = false
  const unlisten: Promise<UnlistenFn>[] = [
    listen<BrowserConfirm | null>(CONFIRM_EVENT, ({ payload }) => {
      if (payload) once(`browser:${payload.id}`, 'browser', requester())
    }),
    listen<BrowserControl>(CONTROL_EVENT, ({ payload }) => {
      // The state is published at every change: announce only the moment the agent hands over.
      const now = payload.mode === 'handoff'
      if (now && !handoff) void announce(conversations, 'browser', requester()).catch(() => {})
      handoff = now
    }),
    listen<ApprovalCard | null>(APPROVAL_EVENT, ({ payload }) => {
      if (payload) once(`service:${payload.id}`, 'service', requester())
    }),
    listen<string>(OPEN_EVENT, ({ payload }) => {
      if (openChatId() !== payload) navigate(`/c/${payload}`)
    }),
  ]
  return () => {
    stopTurns()
    for (const stop of unlisten) void stop.then((fn) => fn()).catch(() => {})
  }
}

/** Settings: shows a notification now, whatever the window and the choices, to check the system lets it through. */
export function sendTestNotification(): Promise<boolean> {
  return show({
    kind: 'test',
    title: t('desktop.notifications.app'),
    body: t('desktop.notifications.test_body'),
    action: t('desktop.notifications.action.open_app'),
    conversationId: null,
    evenIfFocused: true,
  })
}

/** Runs the notifications for the life of the component; mounted once, in `MainShell`. */
export function useAgentNotifications(): void {
  const { conversations } = useData()
  useEffect(() => startAgentNotifications(conversations), [conversations])
}

/** Test helper: forget what was already announced. */
export function resetAgentNotifications(): void {
  sent.clear()
}
