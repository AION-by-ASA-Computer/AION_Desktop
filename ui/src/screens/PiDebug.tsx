/**
 * Pi debug screen (phase 0 "smoke" page).
 *
 * Talks to the pi process owned by the Tauri shell without any chat-ui component:
 * - sends raw RPC commands through the shell command `pi_send`;
 * - shows every record pi writes on stdout, received as `pi://record` events;
 * - rebuilds the assistant text from `message_update` / `text_delta` records.
 *
 * Used to verify the shell <-> pi link end to end. Kept afterwards as a diagnostics page, rendered by
 * `App` at `/debug` inside `MainShell`.
 * Protocol reference: pi/bin/pi/docs/rpc.md and json.md.
 */
import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import './PiDebug.css'

/** A stdout record of pi. Only `type` is relied on; the rest is shown as raw JSON. */
type PiRecord = { type?: string; id?: string; [key: string]: unknown }

/** Payload of `pi://exit`, emitted by the shell when pi's stdout closes. */
type PiExit = { code: number | null }

/** One line of the log: what was sent to pi, what came back, or a shell-side error. */
interface LogEntry {
  seq: number
  at: string
  direction: 'out' | 'in' | 'error'
  label: string
  body: unknown
}

/** The log is a plain list with no virtualization, so it is capped to stay responsive. */
const MAX_LOG_ENTRIES = 500

/** Debug page: buttons for common RPC commands, the streamed answer and the record log. */
export default function PiDebug() {
  const [log, setLog] = useState<LogEntry[]>([])
  const [prompt, setPrompt] = useState('')
  const [answer, setAnswer] = useState('')
  const [running, setRunning] = useState(false)
  const [exit, setExit] = useState<PiExit | null>(null)
  const seq = useRef(0)
  const requestId = useRef(0)

  /** Appends one entry to the log, dropping the oldest ones past the cap. */
  const append = (direction: LogEntry['direction'], label: string, body: unknown) => {
    const entry: LogEntry = {
      seq: ++seq.current,
      at: new Date().toLocaleTimeString(),
      direction,
      label,
      body,
    }
    setLog((prev) => [...prev, entry].slice(-MAX_LOG_ENTRIES))
  }

  // Subscribe once, before any command can be sent, so a fast response is never missed
  // (rpc.md "Run lifecycle"). `disposed` handles React StrictMode's double mount: a listener
  // that resolves after cleanup is removed immediately.
  useEffect(() => {
    let disposed = false
    const unlisteners: UnlistenFn[] = []
    const keep = (unlisten: UnlistenFn) => (disposed ? unlisten() : unlisteners.push(unlisten))

    listen<PiRecord>('pi://record', ({ payload }) => {
      const record = payload
      append('in', describe(record), record)
      // Track the run so the UI knows when pi will not continue on its own.
      if (record.type === 'agent_start') setRunning(true)
      if (record.type === 'agent_settled') setRunning(false)
      const delta = textDelta(record)
      if (delta) setAnswer((text) => text + delta)
    }).then(keep)

    listen<PiExit>('pi://exit', ({ payload }) => {
      setExit(payload)
      setRunning(false)
      append('error', 'pi exited', payload)
    }).then(keep)

    return () => {
      disposed = true
      unlisteners.forEach((unlisten) => unlisten())
    }
  }, [])

  /** Sends one RPC command with a fresh `id`, logging it and any shell-side error. */
  const send = async (command: Omit<PiRecord, 'id'>) => {
    const full = { id: `ui-${++requestId.current}`, ...command }
    append('out', describe(full), full)
    try {
      await invoke('pi_send', { command: full })
    } catch (err) {
      append('error', 'pi_send failed', String(err))
    }
  }

  /**
   * Copies the pi records seen so far (only what pi wrote, not our commands) to the clipboard as
   * JSONL. Pasted into `src/backend/pi/fixtures/` it becomes a real-pi fixture for translator tests.
   */
  const copyJsonl = async () => {
    const jsonl = log
      .filter((entry) => entry.direction === 'in')
      .map((entry) => JSON.stringify(entry.body))
      .join('\n')
    try {
      await navigator.clipboard.writeText(jsonl)
      append('out', 'copied JSONL', { records: jsonl ? jsonl.split('\n').length : 0 })
    } catch (err) {
      append('error', 'clipboard failed', String(err))
    }
  }

  /** Starts a new prompt and clears the previous answer. */
  const sendPrompt = () => {
    const message = prompt.trim()
    if (!message) return
    setAnswer('')
    void send({ type: 'prompt', message })
  }

  return (
    <div className="pi-debug">
      <header>
        <h1>pi · debug RPC</h1>
        <span className={`status ${exit ? 'down' : running ? 'busy' : 'idle'}`}>
          {exit ? `pi terminato (codice ${exit.code ?? '?'})` : running ? 'in esecuzione' : 'pronto'}
        </span>
      </header>

      <section className="controls">
        <button onClick={() => void send({ type: 'get_state' })}>get_state</button>
        <button onClick={() => void send({ type: 'get_available_models' })}>get_available_models</button>
        <button onClick={() => void send({ type: 'abort' })} disabled={!running}>
          abort
        </button>
        <button onClick={() => void copyJsonl()}>Copia registrazione JSONL</button>
        <button onClick={() => setLog([])}>Pulisci log</button>
      </section>

      <section className="prompt">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Scrivi un prompt (serve una chiave del provider esportata nel terminale)"
          rows={3}
          onKeyDown={(e) => {
            // Cmd/Ctrl+Enter sends, plain Enter keeps adding lines.
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) sendPrompt()
          }}
        />
        <button onClick={sendPrompt} disabled={running || !prompt.trim()}>
          Invia prompt
        </button>
      </section>

      <section className="answer">
        <h2>Risposta</h2>
        <pre>{answer || '—'}</pre>
      </section>

      <section className="log">
        <h2>Record ({log.length})</h2>
        <ol>
          {log.map((entry) => (
            <li key={entry.seq} className={entry.direction}>
              <details>
                <summary>
                  <span className="dir">{arrow[entry.direction]}</span>
                  <span className="at">{entry.at}</span>
                  <span className="label">{entry.label}</span>
                </summary>
                <pre>{JSON.stringify(entry.body, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

const arrow: Record<LogEntry['direction'], string> = { out: '→', in: '←', error: '!' }

/**
 * Short label for a record: its type, plus the inner event for streaming updates and the
 * command name and outcome for responses, so the log is readable without expanding entries.
 */
function describe(record: PiRecord): string {
  if (record.type === 'message_update') {
    const inner = (record.assistantMessageEvent as { type?: string } | undefined)?.type
    return `message_update · ${inner ?? '?'}`
  }
  if (record.type === 'response') {
    return `response · ${String(record.command)} · ${record.success ? 'ok' : 'errore'}`
  }
  return record.type ?? '(senza type)'
}

/** Returns the text chunk of a `message_update` / `text_delta` record, if it is one. */
function textDelta(record: PiRecord): string | null {
  if (record.type !== 'message_update') return null
  const event = record.assistantMessageEvent as { type?: string; delta?: string } | undefined
  return event?.type === 'text_delta' && typeof event.delta === 'string' ? event.delta : null
}
