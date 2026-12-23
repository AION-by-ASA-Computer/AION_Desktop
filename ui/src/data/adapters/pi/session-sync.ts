/**
 * Keeps pi's session in step with the conversation the user is looking at (Phase 6, T4).
 *
 * Role: a pi process (a "lane", see `lanes.ts`) serves many conversations but keeps one JSONL session file per conversation (the model's
 * context, persisted by pi; the shell owns where the files live: `src-tauri/src/session.rs`).
 * Before every prompt the chat adapter calls {@link SessionSync.ensureSession}, which
 *  1. puts pi on the conversation's session (`switch_session`), creating a branch's session with
 *     pi's `fork` the first time it runs;
 *  2. realigns pi with the transcript: INVARIANT: the user messages of pi's active branch are the
 *     user messages of the stored transcript. "Regenerate" and message deletion remove an exchange
 *     from the transcript; pi still holds it, so pi is rewound with `fork(entryId)` of the first
 *     surplus user message. Without this the discarded exchange would stay in the model's context.
 *  3. activates the chat's agent: the shell writes its instructions where pi's `aion-prompt` extension
 *     reads them at the start of the run (`src-tauri/src/profiles.rs`). Done before every prompt
 *     because a lane is shared by many chats and the agent may have been edited since the last turn.
 *     Each lane has its own copy of those files, so activating the agent of a chat does not change
 *     the one of another chat that is answering at the same time.
 * After the turn settles, {@link SessionTurn.recordEntry} stores the entry id pi gave the prompt
 * (`msg_set_pi_entry`) so the next turn can tell which pi messages the transcript still has.
 *
 * Where the files live: pi writes the file a `fork` creates into the staging folder
 * (`sessions/_pi/`); the shell moves it into the chat's own folder (`sessions/<root>/.pi/`) when
 * it is bound (`conv_set_session`) and answers with the FINAL path. That path, not the one pi
 * reported, is the session from then on, so {@link forkAndBind} switches pi to it right away,
 * before anything else is sent to pi. A fork at the FIRST user message keeps no message, and pi then
 * reports a file it has not written yet: the shell answers with a new empty session of the chat, so
 * the same switch covers that case. pi's tools run in the `cwd` of the shell's answer
 * (`sessions/<root>/workspace/`, or the project folder for a chat of a project) and uploads sit in
 * `sessions/<root>/uploads/`, which is why the turn exposes {@link SessionTurn.sessionRoot} (given
 * by the shell, since it is not always the parent of `cwd`).
 *
 * Moved project folders: when the user relinks a project, the shell rewrites the `cwd` in the
 * session headers and answers `reload: true`. pi reads the header only when it opens a session, so
 * the adapter then switches even when pi already holds that file (`switchTo(path, true)`). The shell
 * says so only once, to the lane that asked first: the other lanes notice the new `cwd` by themselves.
 *
 * Why no cache of "which session pi holds": a provider-key change restarts pi without a
 * `pi://exit`, so the only reliable source is `get_state.sessionFile`, read before every prompt.
 *
 * Two lanes and one session file: a pi never notices that another process appended to the file it
 * holds, so a lane that comes back to a conversation must reopen it. `lanes.ts` lets one lane at a
 * time serve a conversation; here the file is reopened whenever the previous call was for another
 * conversation, or failed: the lane may then have changed hands without pi ever leaving the old file.
 *
 * pi semantics relied on (pi/bin/pi/docs/rpc-commands.md): `fork(entryId)` creates a new session
 * file from the history BEFORE that user message and makes it active (same cwd); `get_fork_messages`
 * lists the user messages of the active branch in order. `switch_session`, `get_state` and the
 * header-only session were verified against the real pi (docs/piano-fase-6-storage.md, T0);
 * `fork`/`get_fork_messages` after a real turn are covered by a test with the real pi and a fake
 * model (`regenerating_an_exchange_rewinds_the_real_pi` in `src-tauri/src/pi.rs`).
 *
 * Legacy / degraded chats: a chat whose user messages have no recorded entry id (created before
 * Phase 6, or its turns were rejected before running) cannot be realigned: pi simply continues on
 * its session. Nothing crashes; at worst a regenerated exchange stays in the model's context.
 *
 * Used only by `chat.ts` (injected by the composition root when running inside the Tauri shell).
 */
import * as ipc from '../shell/ipc'
import type { SessionInfo } from '../shell/ipc'
import type { PiLane } from './client'
import type { PiTransport } from './transport'

/** Shell side of the sessions: the three commands of `session.rs` plus `profile_activate` (a fake in tests). */
export interface SessionStore {
  session(conversationId: string, forceNew?: boolean): Promise<SessionInfo>
  /** Binds the file pi created; resolves to the FINAL path (the shell may have moved the file). */
  setSession(conversationId: string, path: string): Promise<string>
  setPiEntry(conversationId: string, messageId: string, entryId: string): Promise<void>
  /** Makes the agent of the chat the one whose instructions pi adds to the next prompt. */
  activateProfile(conversationId: string): Promise<void>
}

/**
 * The store backed by the Tauri commands.
 *
 * @param lane pi process whose `active-*` files `activateProfile` writes; the rest is lane independent
 */
export function createShellSessionStore(lane: PiLane = 'main'): SessionStore {
  return {
    session: ipc.convSession,
    setSession: ipc.convSetSession,
    setPiEntry: ipc.msgSetPiEntry,
    activateProfile: (conversationId) => ipc.profileActivate(conversationId, lane),
  }
}

/** Handle of the turn being started; used after pi settles. */
export interface SessionTurn {
  /**
   * Store the entry id pi gave this turn's user prompt on the stored user message. A no-op when
   * the prompt never entered the session (rejected, or consumed by an extension). Never throws.
   */
  recordEntry(): Promise<void>
  /**
   * Folder of the chat on disk (`sessions/<root>/`, `SessionInfo.sessionRoot`). Uploads live under
   * it, so the prompt can cite them with an absolute path (see `promptWithAttachments`). Not the
   * parent of pi's cwd for a chat of a project, whose cwd is the project folder.
   */
  readonly sessionRoot: string
}

/** Session synchronisation used by the chat adapter. */
export interface SessionSync {
  /**
   * Make pi's active session the one of `conversationId`, realigned with the stored transcript, and
   * its agent the active one.
   * `currentUserMessageId` is the prompt about to be sent: it is in the transcript already but not
   * in pi yet, so it is left out of the comparison.
   *
   * @throws when pi refuses to switch or fork, or the agent cannot be activated (the turn is then
   * reported as a send failure: an error is better than an answer from the wrong agent)
   */
  ensureSession(conversationId: string, currentUserMessageId: string): Promise<SessionTurn>
}

/** User message of pi's active branch, as `get_fork_messages` lists it. */
interface PiUserMessage {
  entryId: string
  text: string
}

/** Create the session sync over a pi transport and the shell's session commands. */
export function createSessionSync(deps: { client: PiTransport; store: SessionStore }): SessionSync {
  const { client, store } = deps

  /**
   * What the last call left pi on: conversation and working folder. `null` after a failed call, since
   * pi may then hold any file; `undefined` before the first one, when pi has loaded nothing stale.
   */
  let served: { conversationId: string; cwd: string } | null | undefined

  /** User messages of pi's active branch, oldest first. */
  async function piUserMessages(): Promise<PiUserMessage[]> {
    const data = await client.request<{ messages?: PiUserMessage[] }>({ type: 'get_fork_messages' })
    return data?.messages ?? []
  }

  /** File of the session pi currently has open (`undefined` before pi has any). */
  async function currentSessionFile(): Promise<string | undefined> {
    const data = await client.request<{ sessionFile?: string }>({ type: 'get_state' })
    return data?.sessionFile
  }

  /**
   * Switch pi to `path` unless it is already there. `force` switches anyway: the copy pi holds may be
   * old, because the shell rewrote the file's header (a new working folder) or another lane wrote to it.
   */
  async function switchTo(path: string, force = false): Promise<void> {
    if (!force && (await currentSessionFile()) === path) return
    const res = await client.request<{ cancelled?: boolean }>({ type: 'switch_session', sessionPath: path })
    if (res?.cancelled) throw new Error('session switch was cancelled')
  }

  /**
   * `fork` pi at `entryId` (history before it becomes a new active session), bind the new file and
   * move pi onto the path the shell settled on.
   *
   * Why the extra `switch_session`: pi wrote the fork into the staging folder and the shell moves
   * it into the chat's folder when binding it, so pi still points at the old path. Switching
   * (a no-op when the shell did not move it) makes pi's active session the stored one before
   * anything else reads or writes it. It is also what makes a fork without messages work: pi has
   * not written that file, and the shell returns an empty session of its own (`set_session`).
   */
  async function forkAndBind(conversationId: string, entryId: string): Promise<void> {
    const res = await client.request<{ cancelled?: boolean }>({ type: 'fork', entryId })
    if (res?.cancelled) throw new Error('session fork was cancelled')
    const file = await currentSessionFile()
    if (!file) throw new Error('pi reported no session file after fork')
    const finalPath = await store.setSession(conversationId, file)
    await switchTo(finalPath)
  }

  /**
   * After a fork pi may give the kept messages new entry ids. When pi and the transcript hold the
   * same number of user messages, pair them by position and store the ids; this also gives a new
   * branch's inherited messages their ids. With different counts (rejected turns in the
   * transcript) positions are ambiguous, so nothing is stored.
   */
  async function adoptEntryIds(conversationId: string, transcript: SessionInfo['userMessages']): Promise<void> {
    const pi = await piUserMessages()
    if (pi.length !== transcript.length) return
    for (const [i, msg] of transcript.entries()) {
      const entryId = pi[i]!.entryId
      if (msg.piEntryId !== entryId) await store.setPiEntry(conversationId, msg.id, entryId).catch(() => {})
    }
  }

  /** A branch whose parent cannot be forked starts with an empty session of its own. */
  async function startEmpty(conversationId: string): Promise<void> {
    const info = await store.session(conversationId, true)
    if (!info.sessionPath) throw new Error('the shell returned no session file')
    await switchTo(info.sessionPath)
  }

  /** Create a branch's session with pi's `fork` on the parent's session (see module header). */
  async function createBranchSession(conversationId: string, info: SessionInfo, others: SessionInfo['userMessages'], reopen: boolean): Promise<void> {
    const parent = info.parent
    if (!parent?.sessionPath) return startEmpty(conversationId)
    // `reopen` also covers the parent's header, which the shell realigned with the project folder: the
    // fork must inherit it.
    await switchTo(parent.sessionPath, reopen)
    const parentMessages = await piUserMessages()
    // Prefer the recorded entry id; fall back to the position among the parent's user messages.
    const entry = parentMessages.find((m) => m.entryId === parent.forkEntryId) ?? parentMessages[parent.forkOrdinal]
    if (!entry) return startEmpty(conversationId)
    await forkAndBind(conversationId, entry.entryId)
    await adoptEntryIds(conversationId, others)
  }

  /**
   * Rewind pi when it holds user messages the transcript no longer has: those after the last
   * transcript message whose entry id is known, or ALL of them when the transcript has no other
   * user message (the first exchange was regenerated). When the transcript has user messages but
   * none with an entry id there is nothing to anchor on (legacy chat, rejected turns): do nothing.
   */
  async function realign(conversationId: string, others: SessionInfo['userMessages']): Promise<void> {
    const lastKnown = [...others].reverse().find((m) => m.piEntryId)
    if (!lastKnown && others.length > 0) return
    const pi = await piUserMessages()
    const keep = lastKnown ? pi.findIndex((m) => m.entryId === lastKnown.piEntryId) + 1 : 0
    // `keep === 0` with a known anchor means pi does not hold it at all: unknown state, leave it.
    if (lastKnown && keep === 0) return
    const surplus = pi[keep]
    if (!surplus) return
    await forkAndBind(conversationId, surplus.entryId)
    await adoptEntryIds(conversationId, others)
  }

  return {
    async ensureSession(conversationId, currentUserMessageId) {
      const previous = served
      // Forgotten until this call succeeds: a failure at any point, even before pi is asked to switch,
      // means the lane was given to this conversation while pi may still hold the file of the previous one.
      served = null
      const info = await store.session(conversationId)
      const sessionRoot = info.sessionRoot
      const others = info.userMessages.filter((m) => m.id !== currentUserMessageId)
      // See "Two lanes and one session file" and "Moved project folders" in the module header.
      const changed = previous !== undefined && (previous?.conversationId !== conversationId || previous.cwd !== info.cwd)
      const reopen = info.reload || changed
      if (info.sessionPath) {
        await switchTo(info.sessionPath, reopen)
        await realign(conversationId, others)
      } else {
        await createBranchSession(conversationId, info, others, reopen)
      }

      await store.activateProfile(conversationId)

      // Entry ids pi has now: whatever shows up after the prompt belongs to this turn.
      const before = new Set((await piUserMessages()).map((m) => m.entryId))
      served = { conversationId, cwd: info.cwd }
      return {
        sessionRoot,
        async recordEntry() {
          try {
            const entry = (await piUserMessages()).filter((m) => !before.has(m.entryId)).at(-1)
            if (entry) await store.setPiEntry(conversationId, currentUserMessageId, entry.entryId)
          } catch {
            // Only the next realignment is affected (it will find no anchor); the turn itself is fine.
          }
        },
      }
    },
  }
}
