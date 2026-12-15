/**
 * Single gateway between the WebView and the pi process owned by the Tauri shell.
 *
 * Role: the only module that touches `invoke('pi_send')` and the `pi://record` / `pi://exit`
 * events. It correlates command responses by `id` (so callers can `await request(...)`), and fans
 * every record out to subscribers (the chat turn hook, the debug page, ...).
 * When pi runs one session per conversation, this is the one file to change to route records per conversation.
 * Used by: data/adapters/pi/{chat,models}.ts (through `PiTransport`), screens/PiDebug, screens/ProviderKeys. Protocol: pi/bin/pi/docs/rpc.md.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

/** A JSON record written by pi on stdout (response, session event or extension UI request). */
export type PiRecord = { type?: string; id?: string; [key: string]: unknown }

/** A command sent to pi's stdin; `id` is filled in by {@link PiClient.request}. */
export type PiCommand = { type: string; id?: string; [key: string]: unknown }

/** Response record of one command. */
export interface PiResponse extends PiRecord {
  type: 'response'
  command: string
  success: boolean
  data?: unknown
  error?: string
}

/** Payload of `pi://exit`, emitted by the shell when pi's stdout closes. */
export interface PiExit {
  code: number | null
}

type Pending = { resolve: (r: PiResponse) => void; reject: (e: Error) => void }

/** Wraps the Tauri IPC with request/response correlation and subscriptions. */
export class PiClient {
  private recordHandlers = new Set<(record: PiRecord) => void>()
  private exitHandlers = new Set<(exit: PiExit) => void>()
  private pending = new Map<string, Pending>()
  private nextId = 0
  private listening: Promise<void> | null = null

  /**
   * Install the Tauri listeners once (idempotent, safe under React StrictMode because the
   * client is a module singleton, not per component). Every sender awaits this first so that a
   * fast response can never be missed.
   */
  private ensureListening(): Promise<void> {
    if (!this.listening) {
      this.listening = (async () => {
        const unlisten: UnlistenFn[] = []
        unlisten.push(await listen<PiRecord>('pi://record', ({ payload }) => this.onRecord(payload)))
        unlisten.push(await listen<PiExit>('pi://exit', ({ payload }) => this.onExit(payload)))
      })()
    }
    return this.listening
  }

  /** Route a record to the pending request it answers, then to all subscribers. */
  private onRecord(record: PiRecord): void {
    if (record.type === 'response' && record.id && this.pending.has(record.id)) {
      const p = this.pending.get(record.id)!
      this.pending.delete(record.id)
      p.resolve(record as PiResponse)
    }
    this.recordHandlers.forEach((h) => h(record))
  }

  /** pi is gone: fail every outstanding request and tell subscribers. */
  private onExit(exit: PiExit): void {
    const err = new Error(`pi exited (code ${exit.code ?? '?'})`)
    this.pending.forEach((p) => p.reject(err))
    this.pending.clear()
    this.exitHandlers.forEach((h) => h(exit))
  }

  /**
   * Subscribe to every pi record (responses included).
   *
   * @returns the unsubscribe function
   */
  subscribe(handler: (record: PiRecord) => void): () => void {
    void this.ensureListening()
    this.recordHandlers.add(handler)
    return () => this.recordHandlers.delete(handler)
  }

  /** Subscribe to pi exits; returns the unsubscribe function. */
  onProcessExit(handler: (exit: PiExit) => void): () => void {
    void this.ensureListening()
    this.exitHandlers.add(handler)
    return () => this.exitHandlers.delete(handler)
  }

  /**
   * Send a command and wait for its response.
   *
   * @throws when the shell cannot write to pi, pi exits first, or pi answers `success: false`
   * @returns the `data` of the successful response
   */
  async request<T = unknown>(command: PiCommand): Promise<T> {
    await this.ensureListening()
    const id = `ui-${++this.nextId}`
    const response = new Promise<PiResponse>((resolve, reject) => this.pending.set(id, { resolve, reject }))
    try {
      await invoke('pi_send', { command: { ...command, id } })
    } catch (err) {
      this.pending.delete(id)
      throw new Error(String(err), { cause: err })
    }
    const r = await response
    if (!r.success) throw new Error(r.error ?? `${r.command} failed`)
    return r.data as T
  }

  /** Send a record that has no response (for example `extension_ui_response`). */
  async send(command: PiCommand): Promise<void> {
    await this.ensureListening()
    try {
      await invoke('pi_send', { command })
    } catch (err) {
      throw new Error(String(err), { cause: err })
    }
  }
}

/** The shared client instance. */
export const piClient = new PiClient()
