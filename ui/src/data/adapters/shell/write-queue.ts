/**
 * Per-key promise queue that serializes asynchronous writes.
 *
 * Role: the shell commands are independent `invoke` calls whose arrival order is not guaranteed to
 * match the order the UI issued them. The `seq` of messages depends on that order (a user message
 * must land before the assistant one), so the conversations adapter runs every write of one
 * conversation through this queue: the next call starts only when the previous one settled.
 * Reads of the same key also wait for the pending writes, so "write then re-read" is consistent.
 */
export interface WriteQueue {
  /** Run `task` after everything already queued for `key`; resolves/rejects with its result. */
  run<T>(key: string, task: () => Promise<T>): Promise<T>
}

/** Create an independent queue set. */
export function createWriteQueue(): WriteQueue {
  /** Tail of the chain per key; removed when the chain drains so the map does not grow forever. */
  const tails = new Map<string, Promise<unknown>>()
  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      const prev = tails.get(key) ?? Promise.resolve()
      // A failed write must not block the ones behind it: continue on either outcome.
      const result = prev.then(task, task)
      const tail = result.catch(() => {})
      tails.set(key, tail)
      void tail.then(() => {
        if (tails.get(key) === tail) tails.delete(key)
      })
      return result
    },
  }
}
