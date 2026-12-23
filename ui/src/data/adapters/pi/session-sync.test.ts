/**
 * Tests of the pi session synchronisation (T4) with a simulated pi and a simulated shell store.
 *
 * The simulated pi models what matters of the real one (pi/bin/pi/docs/rpc-commands.md): a set of
 * session files, each a list of user entries; `switch_session` makes one active, `fork(entryId)`
 * creates a new file holding the entries BEFORE `entryId` and activates it, `prompt` appends an
 * entry, `get_fork_messages` lists the active file's entries. The simulated shell store keeps the
 * conversation rows the three `session.rs` commands would keep. The real pi `fork` semantics are
 * verified by `regenerating_an_exchange_rewinds_the_real_pi` in `src-tauri/src/pi.rs`, not here.
 */
import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '../shell/ipc'
import type { PiCommand } from './client'
import { createSessionSync, type SessionStore } from './session-sync'
import type { PiTransport } from './transport'

/** Simulated pi with session files. `files` maps path -> user entries ({ entryId, text }). */
function fakePi(initial: Record<string, { entryId: string; text: string }[]> = {}) {
  const files = new Map(Object.entries(initial))
  let active: string | undefined
  let n = 0
  const log: PiCommand[] = []
  const client: PiTransport = {
    subscribe: () => () => {},
    onProcessExit: () => () => {},
    async send() {},
    async request<T>(cmd: PiCommand) {
      log.push(cmd)
      switch (cmd.type) {
        case 'get_state':
          return { sessionFile: active } as T
        case 'switch_session':
          if (!files.has(cmd.sessionPath as string)) throw new Error('no such session')
          active = cmd.sessionPath as string
          return { cancelled: false } as T
        case 'get_fork_messages':
          return { messages: active ? files.get(active) : [] } as T
        case 'fork': {
          const entries = files.get(active!)!
          const at = entries.findIndex((e) => e.entryId === cmd.entryId)
          if (at < 0) throw new Error('entry not found')
          active = `/sessions/fork-${++n}.jsonl`
          files.set(active, entries.slice(0, at))
          return { text: entries[at]!.text, cancelled: false } as T
        }
        default:
          return {} as T
      }
    },
  }
  /** What the real prompt does: append an entry to the active session. */
  const prompt = (text: string) => {
    const entries = files.get(active!)!
    entries.push({ entryId: `e${entries.length + 1}-${text}`, text })
  }
  return { client, log, files, prompt, active: () => active, setActive: (p: string | undefined) => (active = p) }
}

/**
 * Simulated shell store: rows of conversations with their session path and user messages.
 * `move` models the shell relocating a file pi wrote to the staging folder when it binds it
 * (identity by default: the shell found the file already where it belongs).
 */
function fakeStore(
  rows: Record<string, Partial<SessionInfo> & { userMessages?: SessionInfo['userMessages'] }>,
  move: (from: string) => string = (from) => from,
) {
  const calls: string[] = []
  const store: SessionStore = {
    async session(id, forceNew) {
      calls.push(forceNew ? `session:${id}:new` : `session:${id}`)
      const row = rows[id]!
      const base = { cwd: '/data/sessions/root/workspace', sessionRoot: '/data/sessions/root', reload: false }
      if (forceNew) return { ...base, sessionPath: `/sessions/${id}.jsonl`, created: true, parent: null, userMessages: row.userMessages ?? [] }
      return { ...base, sessionPath: null, created: false, parent: null, userMessages: [], ...row }
    },
    async setSession(id, path) {
      calls.push(`setSession:${id}:${path}`)
      const finalPath = move(path)
      rows[id]!.sessionPath = finalPath
      return finalPath
    },
    async setPiEntry(id, messageId, entryId) {
      calls.push(`entry:${id}:${messageId}:${entryId}`)
      const m = rows[id]!.userMessages?.find((x) => x.id === messageId)
      if (m) m.piEntryId = entryId
    },
    async activateProfile(id) {
      calls.push(`activate:${id}`)
    },
  }
  return { store, calls, rows }
}

const um = (id: string, seq: number, piEntryId: string | null) => ({ id, seq, piEntryId })

describe('ensureSession', () => {
  /** Scenario: a brand-new root chat: pi is switched to the file the shell created, and the turn's entry id is stored afterwards. */
  it('switches pi to the new root session and records the prompt entry', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store, calls } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', created: true, userMessages: [um('u1', 1, null)] } })
    const turn = await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u1')
    expect(pi.log.map((c) => c.type)).toEqual(['get_state', 'switch_session', 'get_fork_messages', 'get_fork_messages'])
    expect(pi.active()).toBe('/sessions/a.jsonl')

    pi.prompt('hello')
    await turn.recordEntry()
    expect(calls).toContain('entry:a:u1:e1-hello')
  })

  /** Scenario: the agent of the chat is activated on every turn, also when pi stays on the same session (the agent may have been edited). */
  it('activates the agent of the chat before every prompt', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [], '/sessions/b.jsonl': [] })
    const { store, calls } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl' }, b: { sessionPath: '/sessions/b.jsonl' } })
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    await sync.ensureSession('a', 'u2')
    await sync.ensureSession('b', 'u3')
    expect(calls.filter((c) => c.startsWith('activate'))).toEqual(['activate:a', 'activate:a', 'activate:b'])
  })

  /** Scenario: the instructions cannot be prepared: the turn fails instead of answering as another agent. */
  it('fails the turn when the agent cannot be activated', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl' } })
    store.activateProfile = async () => {
      throw new Error('disk error')
    }
    await expect(createSessionSync({ client: pi.client, store }).ensureSession('a', 'u1')).rejects.toThrow('disk error')
  })

  /** Scenario: after an app restart pi has no session open; reopening the chat switches to its file and keeps the context (no fork). */
  it('reopens an existing chat after a restart without rewinding it', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }, { entryId: 'e2', text: 'q2' }] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, 'e1'), um('u2', 3, 'e2'), um('u3', 5, null)] } })
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u3')
    expect(pi.log.map((c) => c.type)).not.toContain('fork')
    expect(pi.active()).toBe('/sessions/a.jsonl')
  })

  /** Scenario: pi already on the right session (no restart in between): no switch is sent. */
  it('does not switch when pi is already on the chat session', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    pi.setActive('/sessions/a.jsonl')
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] } })
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u1')
    expect(pi.log.map((c) => c.type)).not.toContain('switch_session')
  })

  /** Scenario: a pi restart (key change) leaves pi on another session: the state is read each time, never cached. */
  it('re-checks the active session on every call', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [], '/sessions/b.jsonl': [] })
    const { store } = fakeStore({
      a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] },
      b: { sessionPath: '/sessions/b.jsonl', userMessages: [um('u2', 1, null)] },
    })
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    await sync.ensureSession('b', 'u2')
    await sync.ensureSession('a', 'u1')
    expect(pi.log.filter((c) => c.type === 'switch_session').map((c) => c.sessionPath)).toEqual(['/sessions/a.jsonl', '/sessions/b.jsonl', '/sessions/a.jsonl'])
  })

  /** Scenario: regenerate removed the last exchange from the transcript: pi is rewound with fork at the surplus message and the new file is bound. */
  it('rewinds pi to the transcript when it holds a discarded exchange', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }, { entryId: 'e2', text: 'q2' }] })
    // The transcript kept q1 only; the regenerated prompt is the new message u3.
    const { store, calls } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, 'e1'), um('u3', 3, null)] } })
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u3')
    expect(pi.log.find((c) => c.type === 'fork')).toMatchObject({ entryId: 'e2' })
    expect(calls).toContain('setSession:a:/sessions/fork-1.jsonl')
    // pi now holds exactly the kept message.
    expect(pi.files.get(pi.active()!)).toEqual([{ entryId: 'e1', text: 'q1' }])
  })

  /** Scenario: the shell moved the forked file out of the staging folder: pi is switched to the final path before anything else, and the stored path is the final one. */
  it('switches pi to the path the shell returns after binding a fork', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }, { entryId: 'e2', text: 'q2' }] })
    const relocate = (from: string) => {
      const to = from.replace('/sessions/', '/sessions/root/.pi/')
      pi.files.set(to, pi.files.get(from)!)
      pi.files.delete(from)
      return to
    }
    const { store, rows } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, 'e1'), um('u3', 3, null)] } }, relocate)
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u3')
    expect(pi.active()).toBe('/sessions/root/.pi/fork-1.jsonl')
    expect(rows.a!.sessionPath).toBe('/sessions/root/.pi/fork-1.jsonl')
    // The switch comes right after the bind, before the entry ids are read from the new file.
    const types = pi.log.map((c) => c.type)
    expect(types.lastIndexOf('switch_session')).toBeGreaterThan(types.indexOf('fork'))
  })

  /** Scenario: the shell left the fork where pi wrote it: no second switch is needed. */
  it('does not switch again when the bound path is the one pi already has', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }, { entryId: 'e2', text: 'q2' }] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, 'e1'), um('u3', 3, null)] } })
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u3')
    expect(pi.log.filter((c) => c.type === 'switch_session')).toHaveLength(1)
  })

  /** Scenario: the turn exposes the chat folder the shell names, also when it is not the parent of the cwd (project chat). */
  it('exposes the session root given by the shell', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({
      a: { sessionPath: '/sessions/a.jsonl', cwd: '/Users/me/Documents/AION/Bilancio', sessionRoot: '/data/sessions/a', userMessages: [um('u1', 1, null)] },
    })
    const turn = await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u1')
    expect(turn.sessionRoot).toBe('/data/sessions/a')
  })

  /** Scenario: the project folder was relinked and the shell rewrote the header: pi reopens the file it already holds. */
  it('switches again to the active session when the shell asks for a reload', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store, rows } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] } })
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    rows.a!.reload = true
    await sync.ensureSession('a', 'u2')
    expect(pi.log.filter((c) => c.type === 'switch_session')).toHaveLength(2)
  })

  /**
   * Scenario: a lane is given to another chat but the switch fails, so pi still holds the first chat's
   * file. That chat meanwhile answered on another lane: coming back must reopen the file, not trust it.
   */
  it('reopens the file it still holds after a failed call for another chat', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({
      a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] },
      // The simulated pi has no such file: the switch is refused.
      b: { sessionPath: '/sessions/missing.jsonl', userMessages: [um('u2', 1, null)] },
    })
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    await expect(sync.ensureSession('b', 'u2')).rejects.toThrow('no such session')
    expect(pi.active()).toBe('/sessions/a.jsonl')
    await sync.ensureSession('a', 'u1')
    expect(pi.log.filter((c) => c.type === 'switch_session').map((c) => c.sessionPath)).toEqual([
      '/sessions/a.jsonl',
      '/sessions/missing.jsonl',
      '/sessions/a.jsonl',
    ])
  })

  /** Scenario: same as above, but the call fails before pi is asked anything (the project folder is missing). */
  it('reopens the file it still holds when the other chat had no session to open', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] } })
    const session = store.session
    store.session = async (id, forceNew) => {
      if (id === 'b') throw new Error('project_folder_missing')
      return session(id, forceNew)
    }
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    await expect(sync.ensureSession('b', 'u2')).rejects.toThrow('project_folder_missing')
    await sync.ensureSession('a', 'u1')
    expect(pi.log.filter((c) => c.type === 'switch_session')).toHaveLength(2)
  })

  /** Scenario: the project folder moved and another lane consumed the one-time `reload`: the new `cwd` is enough to reopen the file. */
  it('reopens the session when the working folder changed', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store, rows } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', cwd: '/old', userMessages: [um('u1', 1, null)] } })
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    rows.a!.cwd = '/new'
    await sync.ensureSession('a', 'u1')
    expect(pi.log.filter((c) => c.type === 'switch_session')).toHaveLength(2)
  })

  /** Scenario: consecutive turns of one chat stay on the open session: reopening each time would only cost time. */
  it('does not reopen the session between turns of the same chat', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] } })
    const sync = createSessionSync({ client: pi.client, store })
    await sync.ensureSession('a', 'u1')
    await sync.ensureSession('a', 'u1')
    expect(pi.log.filter((c) => c.type === 'switch_session')).toHaveLength(1)
  })

  /** Scenario: the FIRST exchange was regenerated (the transcript has no other user message): pi writes no file for a fork without messages, so it must end up on the empty session the shell created instead. */
  it('rewinds to an empty session when the first exchange was regenerated', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }] })
    const created = '/sessions/a/.pi/a.jsonl'
    const replaceUnwritten = (from: string) => {
      pi.files.delete(from)
      pi.files.set(created, [])
      return created
    }
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u2', 1, null)] } }, replaceUnwritten)
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u2')
    expect(pi.log.find((c) => c.type === 'fork')).toMatchObject({ entryId: 'e1' })
    expect(pi.active()).toBe(created)
    expect(pi.files.get(pi.active()!)).toEqual([])
  })

  /** Scenario: the transcript has user messages but none with an entry id (legacy): no anchor, so pi is left alone. */
  it('does not rewind when the transcript offers no anchor', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null), um('u2', 3, null)] } })
    await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u2')
    expect(pi.log.map((c) => c.type)).not.toContain('fork')
  })

  /** Scenario: a chat from before Phase 6 (no entry ids, no pi history): the turn proceeds on the session, no fork, no crash. */
  it('continues a legacy chat without entry ids', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null), um('u2', 3, null)] } })
    const turn = await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u2')
    expect(pi.log.map((c) => c.type)).not.toContain('fork')
    pi.prompt('x')
    await expect(turn.recordEntry()).resolves.toBeUndefined()
  })

  /** Scenario: a branch's first turn: switch to the parent's session, fork at the edited message, bind the new file, and store entry ids of the inherited messages. */
  it('creates a branch session with fork on the parent session', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }, { entryId: 'e2', text: 'q2' }, { entryId: 'e3', text: 'q3' }] })
    const { store, calls } = fakeStore({
      b: {
        sessionPath: null,
        parent: { id: 'a', sessionPath: '/sessions/a.jsonl', forkEntryId: 'e2', forkOrdinal: 1 },
        // The branch copied q1 and has the edited q2 as the current message.
        userMessages: [um('b1', 1, null), um('b2', 3, null)],
      },
    })
    await createSessionSync({ client: pi.client, store }).ensureSession('b', 'b2')
    expect(pi.log.filter((c) => c.type === 'switch_session')).toHaveLength(1)
    expect(pi.log.find((c) => c.type === 'fork')).toMatchObject({ entryId: 'e2' })
    expect(calls).toContain('setSession:b:/sessions/fork-1.jsonl')
    expect(calls).toContain('entry:b:b1:e1')
    // The parent's own file is untouched.
    expect(pi.files.get('/sessions/a.jsonl')).toHaveLength(3)
  })

  /** Scenario: the fork entry id is not recorded (inherited message): the position among the parent's user messages is used. */
  it('falls back to the fork ordinal when the entry id is unknown', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'x1', text: 'q1' }, { entryId: 'x2', text: 'q2' }] })
    const { store } = fakeStore({
      b: { sessionPath: null, parent: { id: 'a', sessionPath: '/sessions/a.jsonl', forkEntryId: null, forkOrdinal: 1 }, userMessages: [um('b1', 1, null), um('b2', 3, null)] },
    })
    await createSessionSync({ client: pi.client, store }).ensureSession('b', 'b2')
    expect(pi.log.find((c) => c.type === 'fork')).toMatchObject({ entryId: 'x2' })
  })

  /** Scenario: the parent never ran (no session file): the branch starts an empty session of its own instead of failing. */
  it('starts an empty session when the branch parent cannot be forked', async () => {
    const pi = fakePi({ '/sessions/b.jsonl': [] })
    const { store, calls } = fakeStore({ b: { sessionPath: null, parent: null, userMessages: [um('b2', 1, null)] } })
    await createSessionSync({ client: pi.client, store }).ensureSession('b', 'b2')
    expect(calls).toContain('session:b:new')
    expect(pi.active()).toBe('/sessions/b.jsonl')
  })

  /** Scenario: pi cancels the switch (an extension vetoed it): the error reaches the caller so the turn is reported as failed. */
  it('throws when the switch is cancelled', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const orig = pi.client.request.bind(pi.client)
    pi.client.request = (async (cmd: PiCommand) => (cmd.type === 'switch_session' ? { cancelled: true } : orig(cmd))) as PiTransport['request']
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] } })
    await expect(createSessionSync({ client: pi.client, store }).ensureSession('a', 'u1')).rejects.toThrow(/cancelled/)
  })
})

describe('recordEntry', () => {
  /** Scenario: a prompt that never entered the session (rejected) must not steal the previous turn's entry id. */
  it('records nothing when pi has no new user entry', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [{ entryId: 'e1', text: 'q1' }] })
    const { store, calls } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, 'e1'), um('u2', 3, null)] } })
    const turn = await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u2')
    await turn.recordEntry()
    expect(calls.filter((c) => c.startsWith('entry:'))).toEqual([])
  })

  /** Scenario: a failing store write is swallowed: the finished turn must not turn into an error. */
  it('never throws', async () => {
    const pi = fakePi({ '/sessions/a.jsonl': [] })
    const { store } = fakeStore({ a: { sessionPath: '/sessions/a.jsonl', userMessages: [um('u1', 1, null)] } })
    store.setPiEntry = async () => {
      throw new Error('db down')
    }
    const turn = await createSessionSync({ client: pi.client, store }).ensureSession('a', 'u1')
    pi.prompt('x')
    await expect(turn.recordEntry()).resolves.toBeUndefined()
  })
})
