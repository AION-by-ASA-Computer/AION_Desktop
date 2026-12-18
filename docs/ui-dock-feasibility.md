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
| Plan | **Supported** (via the `aion-plan` pi extension) | The vendor tab is driven by the server orchestrator, which does not exist here; the desktop ships its own `PlanDockPanel` fed by our extension (see below). |
| Sub-agent | **Not supported** today | The tab is driven by `subagent_*` tool events attached to the `delegate_to_agent` tool segment. pi has no built-in sub-agents, so there is nothing to translate. |
| Side thread | **Not supported** today (partly feasible later) | Needs child conversations anchored to a message. pi has no such concept in the protocol; only session forks (see below). |

### Plan

**Status: implemented.** pi itself has no structured plan, so the plan comes from our extension
`pi/extensions/aion-plan.ts` (derived from pi's MIT `plan-mode` example):

- Plan Mode (composer chip Normale/Piano) makes the extension block mutating tools and ask for a numbered
  `Plan:`; it publishes the plan with a fire-and-forget `setWidget("aion-plan", [json])`, which
  `translate.ts` turns into `orchestration_plan_pending` (review) and the desktop `plan_execution` chunk
  (`{mode, status: review|executing|done|none, steps, revision}`).
- The dock tab `plan` (`dock/PlanDockPanel.tsx`, state in `dock/usePlanState.ts`, mirrored to the
  conversation metadata `plan_snapshot`) lets the user edit the steps by hand (`ChatPort.planCommand`
  `update`/`discard`, sent as `/aion-plan ...`), refine them in chat, then run the plan (`planExecute` on the
  next turn, `/aion-plan execute`), with step ticks driven by `[DONE:n]` markers.
- The vendor `TaskPlanManagerV4` and the `use-plan-execution-*` hooks stay dropped: they need the server
  orchestrator.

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

- The Plan tab is now offered (only while the chat has a plan). Do not render the Sub-agent tab as
  functional in the first release; hide it behind a capability check (the data layer exposes no
  sub-agent operations).
- If the Sub-agent tab is wanted, the work is: (1) an AION pi extension that publishes plan / sub-agent
  state, (2) translator mappings for it, (3) a recording of a real run to pin the shapes. Item (3)
  requires a model key and should be done before (2).
