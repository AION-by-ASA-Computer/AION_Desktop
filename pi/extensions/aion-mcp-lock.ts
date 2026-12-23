/**
 * Lock between pi processes, used by `aion-mcp` while it renews the OAuth token of an MCP server.
 *
 * Why: several pi processes run together (the main chat, the side threads, the automations) and each
 * one keeps the tokens in its own memory. Many servers accept a refresh token only once, so two
 * processes renewing at the same time would make the second one fail, and pi answers to that failure
 * by forgetting the sign-in. pi has the same lock for its own `mcp-auth.json`; `aion-mcp` replaces
 * that store, so it must bring its own.
 *
 * The lock is an empty folder: creating one is atomic on every system. It holds no secret.
 * No pi import here, so vitest can load it (`ui/src/pi-extensions/aion-mcp-lock.test.ts`). Written
 * next to `aion-mcp.ts` by `src-tauri/src/pi.rs`.
 */
import { createHash } from "node:crypto";
import { mkdirSync, rmdirSync, statSync } from "node:fs";
import { join } from "node:path";

/** Age after which a lock is considered abandoned (its process was killed while renewing). */
export const LOCK_STALE_MS = 30_000;
/** Longest wait: a little more than the age above, so an abandoned lock never makes a call fail. */
const LOCK_WAIT_MS = LOCK_STALE_MS + 5_000;
const LOCK_RETRY_MS = 100;

/** Folder that represents the lock of `name`; hashed because the name is not a safe file name. */
export function lockPath(dir: string, name: string): string {
  return join(dir, `aion-mcp-refresh-${createHash("sha256").update(name).digest("hex").slice(0, 16)}`);
}

/** Tries to take the lock once, first removing it when abandoned. */
function tryLock(path: string): boolean {
  try {
    if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) rmdirSync(path);
  } catch {
    // Not there, or removed by another process meanwhile.
  }
  try {
    mkdirSync(path);
    return true;
  } catch (e) {
    if ((e as { code?: string }).code === "EEXIST") return false;
    throw e;
  }
}

/**
 * Runs `fn` while no other process runs one for the same `name`. `dir` must be shared by all of
 * them. Throws when the lock stays taken: renewing anyway could sign the user out.
 */
export async function withProcessLock<T>(dir: string, name: string, fn: () => T | Promise<T>): Promise<T> {
  const path = lockPath(dir, name);
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (!tryLock(path)) {
    if (Date.now() > deadline) throw new Error(`another chat is renewing the sign-in of ${name}`);
    await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
  }
  try {
    return await fn();
  } finally {
    try {
      rmdirSync(path);
    } catch {
      // Already removed as abandoned: nothing left to release.
    }
  }
}
