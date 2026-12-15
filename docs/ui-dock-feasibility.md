# Dock tabs feasibility on pi (Phase 2, item 5)

Question: can the pi adapter (`ui/src/data/adapters/pi/translate.ts`) emit what the **Plan**,
**Side thread** and **Sub-agent** dock tabs of the ported chat-ui need? No stubs were added for
anything unsupported; this file is the result.

## Method and limits

- Read `translate.ts` (what it emits today), the chat-ui event types (`ui/src/domain/sse/types.ts`),
  the pi docs (`pi/bin/pi/docs/{json,rpc,rpc-commands,rpc-extension-ui}.md`) and the pi example
  extensions `examples/extensions/{subagent,plan-mode}`.
- Ran the real pi binary (v1.10.0, `PI_OFFLINE=1`, `--mode rpc --no-session`) for query commands
  only: `get_state`, `get_available_models`, `get_available_thinking_levels`, `get_commands`. All
  returned `success: true`.
- **Not verified with a real prompt**: no model call was made (it needs a provider key and costs
  money), so no recording of a real agent run exists. Event shapes for a run come from the pi docs
  and the hand-written translate tests, not from a live recording.

## What `translate.ts` emits today

`turn_started` (by the chat adapter), `llm_step`, `token`, `reasoning`, `tool_event`
(`mcp_elicitation`, `mcp_elicitation_resolved`), tool segments from `tool_execution_start/end`,
`llm_error`, `turn_outcome`, `context_compacting`, `final`. It ignores `tool_execution_update`,
`toolcall_*` and the fire-and-forget extension UI methods (`setStatus`, `setWidget`, `setTitle`,
`set_editor_text`).

It emits **none** of: `orchestration_plan_pending`, `orchestration_task_status`, `plan_phase`,
`plan_progress`, `subagent_*`, or any side-thread conversation.

## Verdicts

| Tab | Verdict | Why |
|---|---|---|
| Plan | **Not supported** today | The tab is driven by `orchestration_plan_pending` and the `orchestration_task_status` / `plan_*` events of the AION server orchestrator. pi has no orchestrator and emits no such record. |
| Sub-agent | **Not supported** today | The tab is driven by `subagent_*` tool events attached to the `delegate_to_agent` tool segment. pi has no built-in sub-agents, so there is nothing to translate. |
| Side thread | **Not supported** today (partly feasible later) | Needs child conversations anchored to a message. pi has no such concept in the protocol; only session forks (see below). |

### Plan

- No pi record carries a structured plan. A plan could only be produced by an extension.
- The pi example `plan-mode` extension (a) restricts tools, (b) extracts numbered steps from the
  assistant text under a `Plan:` header, and (c) reports progress through `setWidget`/`setStatus`
  and `[DONE:n]` markers in the text. In RPC mode `setWidget` arrives as a fire-and-forget
  `extension_ui_request`, which `translate.ts` currently drops.
- Possible later (not verified): ship our own extension (`pi/extensions/`) that publishes the plan
  through a documented channel (for example a `setWidget` payload with a JSON body), and teach the
  translator to turn it into `orchestration_plan_pending` + `plan_progress`. Executing a plan
  ("approve and run") would also need the extension to cooperate; the server orchestrator logic is
  not portable (the manifest marks the hooks `use-plan-execution-*` as `drop`).

### Sub-agent

- The pi example `subagent` extension runs each sub-agent as a **separate `pi` subprocess** and
  exposes one tool (`subagent`) with single/parallel/chain modes. Progress is reported through the
  tool's `onUpdate` callback, which pi publishes as `tool_execution_update` records with
  `partialResult.details` (a `SubagentDetails` object with per-agent results, usage, messages).
- Today `translate.ts` ignores `tool_execution_update`. Mapping it to `subagent_step` /
  `subagent_*` events is possible in principle (the details contain the sub-agent's tool calls),
  but it would be tied to the shape of that one example extension, and the sub-agents'
  conversations (`sub_*` ids) would have to be synthesised by the adapter. Not verified against a
  live run.
- The final tool result is plain text, so without the extension a delegated task is only
  a normal tool card.

### Side thread

- chat-ui's side thread is a child conversation anchored to a message of the parent, with its own
  history. In the desktop app the conversation store is ours (`SideThreadsPort`, no adapter yet), so
  the *store* side is easy: a child conversation with `forked_from_id` and an anchor.
- The *run* side maps onto pi only if a side-thread turn can run in an isolated session. pi offers
  `new_session`, `fork {entryId}`, `clone`, `switch_session`, `get_tree`, `get_fork_messages`. The
  adapter already allows one pi session at a time (`new_session` on conversation change), so a side
  thread would be "a normal conversation whose first prompt carries the anchored excerpt as context".
  That needs no new translator events, but it is a product decision (how the excerpt is injected,
  and that the parent turn cannot run concurrently because of the single-turn lock).
- Therefore: the Side thread tab is feasible later **without** pi changes, provided the port gets an
  adapter and the single-turn lock is accepted. It is not implemented in Phase 2.

## Consequences for the next phases

- Do not render the Plan and Sub-agent tabs as functional in the first release; hide them behind a
  capability check (the `ChatPort`/data layer exposes no plan or sub-agent operations).
- If these tabs are wanted, the work is: (1) an AION pi extension that publishes plan / sub-agent
  state, (2) translator mappings for it, (3) a recording of a real run to pin the shapes. Item (3)
  requires a model key and should be done before (2).
