/** Unit tests of the lock `aion-mcp` takes while renewing a token (pi/extensions/aion-mcp-lock.ts). */
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { LOCK_STALE_MS, lockPath, withProcessLock } from '../../../pi/extensions/aion-mcp-lock'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aion-lock-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('withProcessLock', () => {
  /** Scenario: two renewals of the same server overlap: the second waits for the first. */
  it('runs one at a time for the same server', async () => {
    const steps: string[] = []
    const task = (id: string) =>
      withProcessLock(dir, 'web', async () => {
        steps.push(`${id}+`)
        await new Promise((r) => setTimeout(r, 30))
        steps.push(`${id}-`)
      })
    await Promise.all([task('a'), task('b')])
    expect(steps).toEqual(['a+', 'a-', 'b+', 'b-'])
  })

  /** Scenario: the renewal fails: the error reaches pi and the lock is free again. */
  it('releases the lock after an error', async () => {
    await expect(withProcessLock(dir, 'web', () => Promise.reject(new Error('no')))).rejects.toThrow('no')
    expect(existsSync(lockPath(dir, 'web'))).toBe(false)
  })

  /** Scenario: a process was killed while renewing: its lock does not block the others forever. */
  it('takes over an abandoned lock', async () => {
    const path = lockPath(dir, 'web')
    mkdirSync(path)
    const old = new Date(Date.now() - LOCK_STALE_MS - 1000)
    utimesSync(path, old, old)
    await expect(withProcessLock(dir, 'web', () => 'ok')).resolves.toBe('ok')
  })
})
