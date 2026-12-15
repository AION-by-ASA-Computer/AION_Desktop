/**
 * The slice of the pi client the adapters depend on.
 *
 * Role: `PiClient` (client.ts) talks to Tauri IPC, which does not exist in tests or in a plain
 * browser. The pi adapters (`chat.ts`, `models.ts`) are written against this interface instead, so
 * a test can pass a simulated pi and the real `piClient` singleton satisfies it structurally.
 */
import type { PiCommand, PiExit, PiRecord } from './client'

/** Everything the pi adapters need from the pi client. */
export interface PiTransport {
  /** Receive every pi record (responses included); returns the unsubscribe function. */
  subscribe(handler: (record: PiRecord) => void): () => void
  /** Be told when pi exits; returns the unsubscribe function. */
  onProcessExit(handler: (exit: PiExit) => void): () => void
  /** Send a command and wait for its response `data` (rejects on `success: false` or pi exit). */
  request<T = unknown>(command: PiCommand): Promise<T>
  /** Send a record that has no response (for example `extension_ui_response`). */
  send(command: PiCommand): Promise<void>
}
