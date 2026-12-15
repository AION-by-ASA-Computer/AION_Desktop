/**
 * Minimal push-to-pull bridge: a producer pushes values, a consumer reads them as an
 * `AsyncIterable`.
 *
 * Role: pi pushes records on its own schedule (callbacks), while the chat port promises an
 * `AsyncIterable<ChatChunk>`. This channel buffers what the producer emits until the consumer asks
 * for it, so a slow UI never loses chunks and the producer never blocks. It also tells the
 * producer when the consumer walked away (`for await` left early), which the pi chat adapter
 * treats as "stop the turn". Used by: `chat.ts`.
 */

/** Producer side of a {@link Channel}. */
export interface Channel<T> {
  /** Queue a value for the consumer; ignored after the channel closed or the consumer left. */
  push(value: T): void
  /** Finish the stream: the consumer drains the queue, then its loop ends. */
  close(): void
  /**
   * The consumer side. Can be iterated once.
   *
   * @param onLeave called when the consumer stops before `close()` (break, throw or `return()`)
   */
  iterable(onLeave?: () => void): AsyncIterable<T>
}

/** Create an unbounded single-consumer channel. */
export function createChannel<T>(): Channel<T> {
  const queue: T[] = []
  // Resolver of the `next()` call currently waiting for a value, if any.
  let waiting: ((result: IteratorResult<T>) => void) | null = null
  let closed = false

  const done = (): IteratorResult<T> => ({ value: undefined, done: true })

  return {
    push(value) {
      if (closed) return
      if (waiting) {
        const resolve = waiting
        waiting = null
        resolve({ value, done: false })
      } else {
        queue.push(value)
      }
    },
    close() {
      closed = true
      if (waiting) {
        const resolve = waiting
        waiting = null
        resolve(done())
      }
    },
    iterable(onLeave) {
      return {
        [Symbol.asyncIterator]() {
          return {
            next() {
              if (queue.length > 0) return Promise.resolve({ value: queue.shift() as T, done: false })
              if (closed) return Promise.resolve(done())
              return new Promise<IteratorResult<T>>((resolve) => {
                waiting = resolve
              })
            },
            // Called by `for await` on break/throw; also resolves a pending `next()`.
            return() {
              const leftEarly = !closed
              closed = true
              queue.length = 0
              if (waiting) {
                const resolve = waiting
                waiting = null
                resolve(done())
              }
              if (leftEarly) onLeave?.()
              return Promise.resolve(done())
            },
          }
        },
      }
    },
  }
}
