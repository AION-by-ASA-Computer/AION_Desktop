/**
 * The Agents screen: the list of agents with create, edit, duplicate, delete and "use in a new chat".
 *
 * Ported from AION_Agents chat-ui (`components/my-profiles/MyProfilesPanel.tsx`, commit c860fcd, Apache-2.0);
 * see docs/architettura.md, "Profili (agenti)". Differences: data comes from the `profiles` port, the header is the one of
 * the Models page, the built-in agent is listed too (editable, not deletable) and a card can start a chat.
 * The UI says "agents" while code, port and route say "profiles", as in AION Agents.
 * Rendered by `screens/Agents.tsx`.
 */
import { useCallback, useEffect, useState } from 'react'
import { ArrowLeft, Bot, Copy, Loader2, MessageSquarePlus, Pencil, Plus, Sparkles, Trash2 } from 'lucide-react'

import { primaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { randomUUID } from '@/lib/uuid'
import { Link, useRouter } from '@/router'
import { agentErrorText, copyOf } from './agent-form'
import { AgentEditorDialog } from './AgentEditorDialog'
import { DeleteAgentDialog } from './DeleteAgentDialog'

/** Square icon button of a card. */
const iconBtn =
  'focus-ring cursor-pointer rounded-xl p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground disabled:opacity-50 dark:hover:bg-zinc-800'

/** One agent: initial, name, description and its actions. */
function AgentCard({
  agent,
  busy,
  onUse,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  agent: AgentProfile
  /** Another card action is running: buttons are disabled so a double click does not act twice. */
  busy: boolean
  onUse: () => void
  onEdit: () => void
  onDuplicate: () => void
  /** Omitted for the built-in agent, which cannot be deleted. */
  onDelete?: () => void
}) {
  const t = useT()
  return (
    <li className="flex h-full flex-col rounded-3xl border border-border/80 bg-card/60 p-5 shadow-xs dark:border-white/10">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div
            aria-hidden
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-border/60 bg-muted/80 text-sm font-bold dark:border-white/10 dark:bg-zinc-800"
          >
            {agent.name.charAt(0).toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="truncate text-sm font-semibold text-foreground">{agent.name}</h2>
              {agent.builtin ? (
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground dark:bg-zinc-800">
                  {t('desktop.agents.builtin')}
                </span>
              ) : null}
            </div>
            {agent.description ? <p className="line-clamp-2 text-xs text-muted-foreground">{agent.description}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          <button type="button" className={iconBtn} onClick={onEdit} disabled={busy} title={t('myProfilesPage.edit')} aria-label={`${t('myProfilesPage.edit')}: ${agent.name}`}>
            <Pencil className="h-4 w-4" aria-hidden />
          </button>
          <button type="button" className={iconBtn} onClick={onDuplicate} disabled={busy} title={t('myProfilesPage.duplicate')} aria-label={`${t('myProfilesPage.duplicate')}: ${agent.name}`}>
            <Copy className="h-4 w-4" aria-hidden />
          </button>
          {onDelete ? (
            <button type="button" className={cn(iconBtn, 'hover:text-destructive')} onClick={onDelete} disabled={busy} title={t('myProfilesPage.delete')} aria-label={`${t('myProfilesPage.delete')}: ${agent.name}`}>
              <Trash2 className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>
      {/* `mt-auto` keeps the button at the bottom when cards of a row have different heights. */}
      <div className="mt-auto pt-4">
        <button
          type="button"
          onClick={onUse}
          disabled={busy}
          className="focus-ring inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium text-foreground transition hover:bg-muted disabled:opacity-50"
        >
          <MessageSquarePlus className="h-3.5 w-3.5" aria-hidden />
          {t('desktop.agents.use')}
        </button>
      </div>
    </li>
  )
}

export default function AgentsPage() {
  const t = useT()
  const router = useRouter()
  const { profiles, conversations } = useData()
  /** Null until the first load finished. */
  const [agents, setAgents] = useState<AgentProfile[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  /** Open editor: an agent to edit, null to create one, undefined when closed. */
  const [editing, setEditing] = useState<AgentProfile | null | undefined>(undefined)
  const [deleting, setDeleting] = useState<AgentProfile | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  /** Re-read the list; called on mount and after every change. */
  const load = useCallback(async () => {
    try {
      setAgents(await profiles.list())
    } catch (err) {
      setError(agentErrorText(err, t))
    }
  }, [profiles, t])

  useEffect(() => {
    // State is written only after the awaited port call, never synchronously in the effect body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  /** Drop the messages of the previous action, so a new one never shows a stale result. */
  const clearMessages = () => {
    setError(null)
    setNotice(null)
  }

  const openEditor = (agent: AgentProfile | null) => {
    clearMessages()
    setEditing(agent)
  }

  const handleSaved = () => {
    setEditing(undefined)
    setNotice(t('myProfilesPage.saved'))
    void load()
  }

  const duplicate = async (agent: AgentProfile) => {
    clearMessages()
    setBusy(true)
    try {
      await profiles.create(copyOf(agent, t))
      setNotice(t('desktop.agents.duplicated'))
      await load()
    } catch (err) {
      setError(agentErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  const confirmDelete = async () => {
    if (!deleting) return
    setDeleteError(null)
    setBusy(true)
    try {
      await profiles.delete(deleting.slug)
      setDeleting(null)
      setNotice(t('myProfilesPage.deleted'))
      await load()
    } catch (err) {
      setDeleteError(agentErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  /**
   * Open a new chat that uses `agent`. The agent is stored on the conversation first (this creates its row,
   * which stays out of the sidebar until a message is sent), so the chat already shows it when it opens.
   */
  const startChatWith = async (agent: AgentProfile) => {
    clearMessages()
    setBusy(true)
    const id = randomUUID()
    try {
      await conversations.setProfile(id, agent.slug)
      router.push(`/c/${id}`)
    } catch (err) {
      setError(agentErrorText(err, t))
      setBusy(false)
    }
  }

  // Only the built-in agent exists: show what this page is for next to it.
  const onlyBuiltin = agents !== null && agents.every((a) => a.builtin)

  return (
    // The shell does not scroll its content: the page owns its scroll area.
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl px-4 py-6 text-foreground sm:px-6">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary">
              <Bot className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">{t('desktop.agents.title')}</h1>
              <p className="text-sm text-muted-foreground">{t('desktop.agents.subtitle')}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="focus-ring inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              {t('desktop.models.back')}
            </Link>
            <button type="button" onClick={() => openEditor(null)} className={cn(primaryBtn, 'focus-ring h-9')}>
              <Plus className="h-4 w-4" aria-hidden />
              {t('myProfilesPage.new')}
            </button>
          </div>
        </header>

        {error ? (
          <p role="alert" className="mb-5 rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive sm:text-sm">
            {error}
          </p>
        ) : null}
        {notice ? (
          <p
            role="status"
            className="mb-5 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-800 sm:text-sm dark:text-emerald-200"
          >
            {notice}
          </p>
        ) : null}

        {agents === null && !error ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t('myProfilesPage.loading')}
          </p>
        ) : null}

        {agents ? (
          <ul className="grid grid-cols-1 items-stretch gap-5 md:grid-cols-2">
            {agents.map((agent) => (
              <AgentCard
                key={agent.slug}
                agent={agent}
                busy={busy}
                onUse={() => void startChatWith(agent)}
                onEdit={() => openEditor(agent)}
                onDuplicate={() => void duplicate(agent)}
                onDelete={
                  agent.builtin
                    ? undefined
                    : () => {
                        clearMessages()
                        setDeleteError(null)
                        setDeleting(agent)
                      }
                }
              />
            ))}
          </ul>
        ) : null}

        {onlyBuiltin ? (
          <div className="mt-5 flex flex-col items-center gap-2 rounded-3xl border border-dashed border-border px-6 py-10 text-center">
            <Sparkles className="h-6 w-6 text-muted-foreground" aria-hidden />
            <p className="text-sm font-semibold">{t('myProfilesPage.empty')}</p>
            <p className="max-w-md text-xs leading-relaxed text-muted-foreground">{t('desktop.agents.emptyHint')}</p>
          </div>
        ) : null}
      </div>

      {editing !== undefined ? <AgentEditorDialog agent={editing} onSaved={handleSaved} onClose={() => setEditing(undefined)} /> : null}
      {deleting ? (
        <DeleteAgentDialog
          agent={deleting}
          deleting={busy}
          error={deleteError}
          onConfirm={() => void confirmDelete()}
          onClose={() => setDeleting(null)}
        />
      ) : null}
    </div>
  )
}
