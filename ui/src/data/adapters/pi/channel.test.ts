/**
 * Tests of the push-to-pull channel that turns pi callbacks into an `AsyncIterable`.
 *
 * Each test states the producer/consumer interleaving it covers.
 */
import { describe, expect, it, vi } from 'vitest'
import { createChannel } from './channel'

/** Drain an iterable into an array. */
async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const v of it) out.push(v)
  return out
}

describe('createChannel', () => {
  /** Scenario: the producer is faster than the consumer; nothing may be lost or reordered. */
  it('buffers values pushed before the consumer reads, in order', async () => {
    const ch = createChannel<number>()
    ch.push(1)
    ch.push(2)
    ch.close()
    expect(await collect(ch.iterable())).toEqual([1, 2])
  })

  /** Scenario: the consumer is waiting on `next()` when the producer pushes and then closes. */
  it('wakes a waiting consumer and ends the loop on close', async () => {
    const ch = createChannel<string>()
    const pending = collect(ch.iterable())
    ch.push('a')
    ch.push('b')
    ch.close()
    expect(await pending).toEqual(['a', 'b'])
  })

  /** Scenario: the consumer breaks out of `for await` before the turn ended (stop button). */
  it('calls onLeave when the consumer leaves early, and ignores later pushes', async () => {
    const ch = createChannel<number>()
    const onLeave = vi.fn()
    const seen: number[] = []
    ch.push(1)
    ch.push(2)
    for await (const v of ch.iterable(onLeave)) {
      seen.push(v)
      break
    }
    ch.push(3)
    expect(seen).toEqual([1])
    expect(onLeave).toHaveBeenCalledTimes(1)
  })

  /** Scenario: the stream finished normally, so finishing the loop must not look like a stop. */
  it('does not call onLeave when the stream was closed by the producer', async () => {
    const ch = createChannel<number>()
    const onLeave = vi.fn()
    ch.push(1)
    ch.close()
    await collect(ch.iterable(onLeave))
    expect(onLeave).not.toHaveBeenCalled()
  })
})
