/**
 * The Agents page ("Vetrina"): a grid of colour posters, one per agent, with "new chat", edit and a menu.
 *
 * Role: lists the agents of the `profiles` port and runs their actions: start a chat with one, create (dialog),
 * edit (dialog), duplicate and delete (confirmation). At first run (only the built-in AION exists) the page shows
 * AION beside a large invitation to create the first agent, with four ready examples one click away.
 * Side effects: `profiles.create/delete`, `conversations.setProfile` + navigation to `/c/<id>` for a new chat.
 * Messages after an action appear as a toast. The UI says "agents"; code, port and route say "profiles".
 * Rendered by `screens/Agents.tsx` at `/profiles`.
 */
import { AlertTriangle, Copy, Ellipsis, Loader2, Plus, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react'

import { useData } from '@/data/data-context'
import type { AgentProfile } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { randomUUID } from '@/lib/uuid'
import { useRouter } from '@/router'
import { EXAMPLES, type AgentExample } from './agent-examples'
import { agentErrorText, copyOf } from './agent-form'
import { colorStyle, lookOf, SymbolIcon } from './agent-look'
import { AgentEditorDialog } from './AgentEditorDialog'
import { DeleteAgentDialog } from './DeleteAgentDialog'
import './agents.css'

/** Where the open "more actions" menu sits (viewport pixels, below its button) and whose menu it is. */
interface MenuState {
  agent: AgentProfile
  top: number
  right: number
  /** The button that opened it, to give focus back on close. */
  trigger: HTMLElement
}

/**
 * Menu of the less common actions of one agent (duplicate, delete). Keyboard: arrows move, Esc closes and
 * returns focus to the button, a click outside closes.
 */
function PosterMenu({ menu, onClose, onDuplicate, onDelete }: { menu: MenuState; onClose: () => void; onDuplicate: () => void; onDelete: () => void }) {
  const t = useT()
  const ref = useRef<HTMLDivElement | null>(null)

  const close = useCallback(
    (restoreFocus: boolean) => {
      onClose()
      if (restoreFocus) menu.trigger.focus()
    },
    [menu.trigger, onClose],
  )

  // Focus the first item on open; close on any pointer press outside the menu.
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !menu.trigger.contains(e.target as Node)) close(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [close, menu.trigger])

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      close(true)
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    const step = e.key === 'ArrowDown' ? 1 : -1
    items[(at + step + items.length) % items.length]?.focus()
  }

  return (
    <div ref={ref} role="menu" className="ag-menu ag-scope" style={{ top: menu.top, right: menu.right }} onKeyDown={onKey}>
      <button type="button" role="menuitem" onClick={onDuplicate}>
        <Copy aria-hidden />
        {t('desktop.agents.duplicate')}
      </button>
      {/* The built-in agent can be duplicated and edited, never deleted. */}
      {menu.agent.builtin ? null : (
        <button type="button" role="menuitem" className="del" onClick={onDelete}>
          <Trash2 aria-hidden />
          {t('desktop.agents.delete')}
        </button>
      )}
    </div>
  )
}

/**
 * One poster: the agent as a colour field with its symbol, name, description and actions. A click anywhere on it
 * that is not on another button edits the agent: the hit area of "Edit" covers the whole poster (`.hit` in
 * agents.css), because the poster itself cannot be a button while it contains buttons.
 */
function Poster({
  agent,
  wide,
  busy,
  onChat,
  onEdit,
  onMenu,
}: {
  agent: AgentProfile
  wide: boolean
  busy: boolean
  onChat: () => void
  onEdit: () => void
  onMenu: (trigger: HTMLElement) => void
}) {
  const t = useT()
  const look = lookOf(agent)
  return (
    <li className={`ag-ps${wide ? ' w' : ''}`} style={colorStyle(look.color)}>
      <SymbolIcon symbol={look.symbol} className="big" />
      <h2>{agent.name}</h2>
      {agent.description ? <p>{agent.description}</p> : null}
      <div className="ac">
        <button type="button" className="ag-btn go" onClick={onChat} disabled={busy}>
          {t('desktop.agents.newChat')}
        </button>
        <button type="button" className="ag-btn hit" onClick={onEdit} disabled={busy}>
          {t('desktop.agents.edit')}
        </button>
        <button
          type="button"
          className="ag-btn sq"
          aria-haspopup="menu"
          aria-label={t('desktop.agents.moreFor', { name: agent.name })}
          title={t('desktop.agents.more')}
          disabled={busy}
          onClick={(e) => onMenu(e.currentTarget)}
        >
          <Ellipsis aria-hidden />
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
  const [toast, setToast] = useState<string | null>(null)
  /** Open editor: an agent to edit, null to create one, undefined when closed. */
  const [editing, setEditing] = useState<AgentProfile | null | undefined>(undefined)
  /** Example the editor opens with (first-run buttons); only meaningful when `editing` is null. */
  const [example, setExample] = useState<AgentExample | undefined>(undefined)
  const [deleting, setDeleting] = useState<AgentProfile | null>(null)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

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

  // Stop a pending toast timer when the page goes away.
  useEffect(() => () => clearTimeout(toastTimer.current), [])

  /** Show `text` for a few seconds, replacing any message still visible. */
  const say = (text: string) => {
    clearTimeout(toastTimer.current)
    setToast(text)
    toastTimer.current = setTimeout(() => setToast(null), 4500)
  }

  const openEditor = (agent: AgentProfile | null, start?: AgentExample) => {
    setError(null)
    setMenu(null)
    setExample(start)
    setEditing(agent)
  }

  const handleSaved = (saved: AgentProfile, created: boolean) => {
    // A saved edit keeps the dialog open; only a newly created agent closes it.
    if (created) setEditing(undefined)
    // A saved edit is confirmed inside the dialog itself (footer note); a page toast behind it would be redundant.
    if (created) say(t('desktop.agents.created', { name: saved.name }))
    void load()
  }

  const duplicate = async (agent: AgentProfile) => {
    setMenu(null)
    setError(null)
    setBusy(true)
    try {
      await profiles.create(copyOf(agent, t))
      say(t('desktop.agents.duplicated'))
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
      const { name } = deleting
      setDeleting(null)
      say(t('desktop.agents.deleted', { name }))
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
    setError(null)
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

  const openMenu = (agent: AgentProfile, trigger: HTMLElement) => {
    // Pressing the trigger of the menu that is already open closes it.
    if (menu?.trigger === trigger) return setMenu(null)
    const rect = trigger.getBoundingClientRect()
    setMenu({ agent, trigger, top: rect.bottom + 6, right: Math.max(8, window.innerWidth - rect.right) })
  }

  // Only the built-in agent exists: first run.
  const first = agents !== null && agents.every((a) => a.builtin)

  return (
    <div className="ag-page ag-scope">
      {/* The page owns its scroll area; the container above is the one the width breakpoints look at. */}
      <div className={`ag-wr${first ? ' ag-first' : ''}`}>
        <div className="ag-h">
          <div>
            <h1>{t('desktop.agents.title')}</h1>
            <p>{first ? t('desktop.agents.subtitleFirst') : t('desktop.agents.subtitle')}</p>
          </div>
          {agents && !first ? (
            <button type="button" className="ag-btn pri" onClick={() => openEditor(null)}>
              <Plus aria-hidden />
              {t('desktop.agents.newAgent')}
            </button>
          ) : null}
        </div>

        {error ? (
          <p role="alert" className="ag-err-banner">
            <AlertTriangle aria-hidden />
            {error}
          </p>
        ) : null}

        {agents === null && !error ? (
          <p className="ag-none" style={{ textAlign: 'left', padding: 0, display: 'flex', gap: 8, alignItems: 'center' }}>
            <Loader2 className="animate-spin" size={16} aria-hidden />
            {t('desktop.agents.loading')}
          </p>
        ) : null}

        {agents ? (
          <ul className="ag-gr">
            {agents.map((agent) => (
              <Poster
                key={agent.slug}
                agent={agent}
                // The built-in agent is double width, except at first run where it shares the row with the invitation.
                wide={agent.builtin && !first}
                busy={busy}
                onChat={() => void startChatWith(agent)}
                onEdit={() => openEditor(agent)}
                onMenu={(trigger) => openMenu(agent, trigger)}
              />
            ))}
            {first ? (
              <li className="ag-nw">
                <Plus aria-hidden />
                {/* The title is the button and its hit area covers the whole tile (`.hit` in agents.css): the tile
                    itself cannot be a button, because it contains the example buttons. */}
                <b>
                  <button type="button" className="hit" onClick={() => openEditor(null)}>
                    {t('desktop.agents.firstTitle')}
                  </button>
                </b>
                <p>{t('desktop.agents.firstText')}</p>
                <div className="ex">
                  {EXAMPLES.slice(0, 4).map((ex) => (
                    <button key={ex.id} type="button" className="ag-btn" onClick={() => openEditor(null, ex)}>
                      <SymbolIcon symbol={ex.symbol} />
                      {t(`desktop.agents.examples.${ex.id}.title`)}
                    </button>
                  ))}
                  <button type="button" className="ag-btn q" onClick={() => openEditor(null)}>
                    {t('desktop.agents.moreExamples')}
                  </button>
                </div>
              </li>
            ) : (
              <li className="ag-w">
                <button type="button" className="ag-nw" onClick={() => openEditor(null)}>
                  <Plus aria-hidden />
                  <b>{t('desktop.agents.newAgent')}</b>
                  <p>{t('desktop.agents.newTileText')}</p>
                </button>
              </li>
            )}
          </ul>
        ) : null}
      </div>

      {menu ? (
        <PosterMenu
          menu={menu}
          onClose={() => setMenu(null)}
          onDuplicate={() => void duplicate(menu.agent)}
          onDelete={() => {
            const agent = menu.agent
            setMenu(null)
            setDeleteError(null)
            setDeleting(agent)
          }}
        />
      ) : null}
      {toast ? (
        <p role="status" className="ag-toast">
          {toast}
        </p>
      ) : null}
      {editing !== undefined ? (
        <AgentEditorDialog agent={editing} startWith={editing === null ? example : undefined} onSaved={handleSaved} onClose={() => setEditing(undefined)} />
      ) : null}
      {deleting ? (
        <DeleteAgentDialog agent={deleting} deleting={busy} error={deleteError} onConfirm={() => void confirmDelete()} onClose={() => setDeleting(null)} />
      ) : null}
    </div>
  )
}
