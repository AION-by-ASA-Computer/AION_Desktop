/**
 * Tests of the pi client (request/response correlation and exit handling).
 *
 * The Tauri IPC is mocked: `listen` captures the handlers so the tests can play the role of the
 * shell emitting `pi://record` / `pi://exit`, and `invoke` plays `pi_send`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (e: { payload: unknown }) => void>()
const invoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }))
vi.mock('@tauri-apps/api/event', () => ({
  listen: async (name: string, cb: (e: { payload: unknown }) => void) => {
    handlers.set(name, cb)
    return () => handlers.delete(name)
  },
}))

const emit = (name: string, payload: unknown) => handlers.get(name)!({ payload })

/** Fresh module (and so a fresh singleton with no listeners) for each test. */
async function freshClient() {
  vi.resetModules()
  handlers.clear()
  return (await import('./client')).piClient
}

beforeEach(() => invoke.mockReset().mockResolvedValue(undefined))

describe('PiClient', () => {
  /** Scenario: two requests in flight; each response must reach the right caller. */
  it('correlates responses with requests by id', async () => {
    const client = await freshClient()
    const a = client.request({ type: 'get_state' })
    const b = client.request({ type: 'get_available_models' })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2))
    const [idA, idB] = invoke.mock.calls.map((c) => (c[1] as { command: { id: string } }).command.id)
    emit('pi://record', { type: 'response', id: idB, command: 'get_available_models', success: true, data: 'B' })
    emit('pi://record', { type: 'response', id: idA, command: 'get_state', success: true, data: 'A' })
    await expect(a).resolves.toBe('A')
    await expect(b).resolves.toBe('B')
  })

  /** Scenario: pi answers success:false (for example a bad model). */
  it('rejects with pi\'s error message', async () => {
    const client = await freshClient()
    const p = client.request({ type: 'set_model' })
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    const id = (invoke.mock.calls[0][1] as { command: { id: string } }).command.id
    emit('pi://record', { type: 'response', id, command: 'set_model', success: false, error: 'unknown model' })
    await expect(p).rejects.toThrow('unknown model')
  })

  /** Scenario: pi dies during a turn; waiting requests must fail instead of hanging forever. */
  it('rejects pending requests and tells subscribers when pi exits', async () => {
    const client = await freshClient()
    const onExit = vi.fn()
    client.onProcessExit(onExit)
    const p = client.request({ type: 'prompt', message: 'hi' })
    const failed = expect(p).rejects.toThrow('pi exited (code 1)')
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    emit('pi://exit', { code: 1 })
    await failed
    expect(onExit).toHaveBeenCalledWith({ code: 1 })
  })

  /** Scenario: the shell cannot write to pi (it is stopped). */
  it('turns a failing pi_send into a rejected request and forgets it', async () => {
    const client = await freshClient()
    invoke.mockRejectedValueOnce('pi is not running')
    await expect(client.request({ type: 'get_state' })).rejects.toThrow('pi is not running')
  })

  /** Scenario: every record, responses included, is also delivered to subscribers. */
  it('fans records out to subscribers until they unsubscribe', async () => {
    const client = await freshClient()
    const seen = vi.fn()
    const off = client.subscribe(seen)
    await vi.waitFor(() => expect(handlers.has('pi://record')).toBe(true))
    emit('pi://record', { type: 'agent_start' })
    off()
    emit('pi://record', { type: 'agent_settled' })
    expect(seen).toHaveBeenCalledTimes(1)
  })

  /** Scenario: a side lane uses its own events and names itself, so two pi processes never mix. */
  it('keeps the records of a side lane apart from the main one', async () => {
    const main = await freshClient()
    const side = new (await import('./client')).PiClient('side-1')
    const [onMain, onSide] = [vi.fn(), vi.fn()]
    main.subscribe(onMain)
    side.subscribe(onSide)
    await side.send({ type: 'abort' })
    await main.send({ type: 'abort' })
    expect(invoke.mock.calls).toEqual([
      ['pi_send', { command: { type: 'abort' }, lane: 'side-1' }],
      ['pi_send', { command: { type: 'abort' } }],
    ])
    emit('pi://record/side-1', { type: 'agent_start' })
    expect(onSide).toHaveBeenCalledTimes(1)
    expect(onMain).not.toHaveBeenCalled()
  })
})
