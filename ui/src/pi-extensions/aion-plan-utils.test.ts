/**
 * Unit tests for the pure logic of the `aion-plan` pi extension (pi/extensions/aion-plan-utils.ts).
 * They live under ui/src because vitest only collects tests from there; the module under test has
 * no pi imports. The pi event wiring in aion-plan.ts is not covered here (needs the pi runtime).
 */
import { describe, expect, it } from 'vitest'
import {
  allStepsComplete,
  applyPlanCommand,
  applyStepDone,
  stepReminder,
  PLAN_STEP_TOOL,
  buildPlanPayload,
  extractDoneSteps,
  extractTodoItems,
  isSafeCommand,
  markCompletedSteps,
  parsePlanCommand,
  PLAN_EXPLORATION_BUDGET,
  planExplorationVerdict,
  planToolVerdict,
  type PlanState,
} from '../../../pi/extensions/aion-plan-utils'

const steps = (...texts: string[]) => texts.map((text, i) => ({ step: i + 1, text, completed: false }))

describe('isSafeCommand', () => {
  it('allows read-only commands', () => {
    for (const c of ['ls -la', 'cat a.txt', 'git status', 'git log --oneline', 'rg foo', 'sed -n 1,5p f']) {
      expect(isSafeCommand(c), c).toBe(true)
    }
  })
  it('blocks destructive commands, redirections and unknown commands', () => {
    for (const c of ['rm -rf x', 'mv a b', 'git commit -m x', 'echo hi > f', 'npm install', 'sudo ls', 'python x.py']) {
      expect(isSafeCommand(c), c).toBe(false)
    }
  })
})

describe('extractTodoItems', () => {
  it('extracts numbered steps under the Plan: header and cleans markdown', () => {
    const msg = 'Intro\n\nPlan:\n1. **Read** the `config` file\n2. Update the loader module\n'
    const items = extractTodoItems(msg)
    expect(items.map((i) => i.text)).toEqual(['Read the config file', 'Update the loader module'])
    expect(items.map((i) => i.step)).toEqual([1, 2])
  })
  it('uses the LAST Plan: section (thinking draft precedes the visible plan)', () => {
    const msg = 'Plan:\n1. Old draft step here\n\nPlan:\n1. Final step one\n2. Final step two'
    expect(extractTodoItems(msg).map((i) => i.text)).toEqual(['Final step one', 'Final step two'])
  })
  it('returns nothing without a Plan: header', () => {
    expect(extractTodoItems('1. Just a list item here')).toEqual([])
  })
})

describe('done markers', () => {
  it('recognises the [DONE:n] variants and "Step n done"', () => {
    expect(extractDoneSteps('[DONE:1] [DONE: 2] [Done:3] Step 4 is complete').sort()).toEqual([1, 2, 3, 4])
  })
  it('does not match negated phrases', () => {
    expect(extractDoneSteps('Step 9 is not done')).toEqual([])
  })
  it('markCompletedSteps flags each step once', () => {
    const items = steps('aaaaaa', 'bbbbbb')
    expect(markCompletedSteps('[DONE:2]', items)).toBe(1)
    expect(markCompletedSteps('[DONE:2]', items)).toBe(0)
    expect(items.map((i) => i.completed)).toEqual([false, true])
  })
  it('allStepsComplete detects whole-plan wrap-up phrasing', () => {
    expect(allStepsComplete('All steps are complete.')).toBe(true)
    expect(allStepsComplete('Still working')).toBe(false)
  })
})

describe('parsePlanCommand', () => {
  it('parses mode, discard, update and execute', () => {
    expect(parsePlanCommand('mode plan')).toEqual({ kind: 'mode', mode: 'plan' })
    expect(parsePlanCommand('discard')).toEqual({ kind: 'discard' })
    const up = parsePlanCommand('update [{"text":" A  b "},"second"]')
    expect(up).toEqual({
      kind: 'update',
      steps: [
        { step: 1, text: 'A b', completed: false },
        { step: 2, text: 'second', completed: false },
      ],
    })
    expect(parsePlanCommand('execute [{"text":"x","completed":true}]').kind).toBe('execute')
  })
  it('reports errors for bad input', () => {
    for (const a of ['', 'mode toggle', 'update nope', 'update []', 'execute [{"text":" "}]', 'wat']) {
      expect(parsePlanCommand(a).kind, a).toBe('error')
    }
  })
})

describe('applyPlanCommand', () => {
  const draft: PlanState = { mode: 'plan', steps: steps('one', 'two'), revision: 3 }
  it('mode is idempotent and keeps the draft', () => {
    const same = applyPlanCommand(draft, { kind: 'mode', mode: 'plan' })
    expect(same).toBe(draft)
    expect(applyPlanCommand(draft, { kind: 'mode', mode: 'normal' }).steps).toEqual(draft.steps)
  })
  it('update bumps revision; execute resets completion and enters execute', () => {
    expect(applyPlanCommand(draft, { kind: 'update', steps: steps('x') })).toMatchObject({ revision: 4 })
    const ex = applyPlanCommand(draft, { kind: 'execute', steps: [{ step: 1, text: 'x', completed: true }] })
    expect(ex).toMatchObject({ mode: 'execute', revision: 4 })
    expect(ex.steps[0].completed).toBe(false)
  })
  it('mode sync does not interrupt an execution; discard clears everything', () => {
    const ex: PlanState = { mode: 'execute', steps: steps('x'), revision: 1 }
    expect(applyPlanCommand(ex, { kind: 'mode', mode: 'normal' })).toBe(ex)
    expect(applyPlanCommand(ex, { kind: 'discard' })).toEqual({ mode: 'normal', steps: [], revision: 2 })
  })
})

describe('planToolVerdict', () => {
  it('blocks edit/write, allows read-only builtins', () => {
    expect(planToolVerdict('write', {}).block).toBe(true)
    expect(planToolVerdict('edit', {}).block).toBe(true)
    for (const t of ['read', 'grep', 'find', 'ls']) expect(planToolVerdict(t, {}).block).toBe(false)
  })
  it('allows bash only when safe', () => {
    expect(planToolVerdict('bash', { command: 'ls' }).block).toBe(false)
    expect(planToolVerdict('bash', { command: 'rm -rf /' }).block).toBe(true)
  })
  it('lets other tools through only with readOnlyHint', () => {
    expect(planToolVerdict('mcp__browser__snapshot', {}, { readOnlyHint: true }).block).toBe(false)
    expect(planToolVerdict('mcp__browser__click', {}, { readOnlyHint: false }).block).toBe(true)
    expect(planToolVerdict('codemode', {}, undefined).block).toBe(true)
  })
})

describe('questions asked while planning', () => {
  const questions = [{ question: 'Format?', options: [], multiSelect: false }]

  /** Scenario: asking is allowed in plan mode (the questions wait for the end of the plan). */
  it('lets ask_user through in plan mode', () => {
    expect(planToolVerdict('ask_user', {}).block).toBe(false)
  })

  /** Scenario: published with the plan under review, even without steps, and never once approved. */
  it('publishes them only while the plan is in review', () => {
    const state = { mode: 'plan' as const, steps: steps('one'), revision: 1, questions }
    expect(buildPlanPayload(state)?.questions).toEqual(questions)
    expect(buildPlanPayload({ ...state, steps: [] })?.questions).toEqual(questions)
    expect(buildPlanPayload(applyPlanCommand(state, { kind: 'execute', steps: state.steps }))?.questions).toBeUndefined()
  })
})

describe('buildPlanPayload', () => {
  it('maps modes to statuses and hides empty or normal-mode drafts', () => {
    const s = steps('one', 'two')
    expect(buildPlanPayload({ mode: 'plan', steps: s, revision: 1 })).toMatchObject({ v: 1, status: 'review', markdown: '1. one\n2. two' })
    expect(buildPlanPayload({ mode: 'execute', steps: s, revision: 1 })?.status).toBe('executing')
    expect(buildPlanPayload({ mode: 'execute', steps: s, revision: 1 })?.markdown).toContain('[ ] one')
    expect(buildPlanPayload({ mode: 'normal', steps: s, revision: 1 })).toBeUndefined()
    expect(buildPlanPayload({ mode: 'plan', steps: [], revision: 1 })).toBeUndefined()
    expect(buildPlanPayload({ mode: 'execute', steps: s, revision: 1 }, true)?.status).toBe('done')
  })
})

// Regression for the first real test: in plan mode the agent browsed a site end to end with
// read-only browser tools instead of planning. Exploration calls are now capped per run.
describe('planExplorationVerdict', () => {
  it('does not count local read-only builtins', () => {
    for (const t of ['read', 'grep', 'find', 'ls']) {
      expect(planExplorationVerdict(t, PLAN_EXPLORATION_BUDGET + 10)).toEqual({ block: false, counts: false })
    }
  })
  it('counts browser/MCP tools and bash until the budget, then blocks', () => {
    expect(planExplorationVerdict('mcp__browser__navigate', 0)).toEqual({ block: false, counts: true })
    expect(planExplorationVerdict('bash', PLAN_EXPLORATION_BUDGET - 1)).toEqual({ block: false, counts: true })
    const over = planExplorationVerdict('mcp__browser__snapshot', PLAN_EXPLORATION_BUDGET)
    expect(over.block).toBe(true)
    expect(over.reason).toContain('Plan:')
  })
  it('simulates a run: exactly PLAN_EXPLORATION_BUDGET calls pass', () => {
    let used = 0
    let allowed = 0
    for (let i = 0; i < PLAN_EXPLORATION_BUDGET + 3; i++) {
      const v = planExplorationVerdict('mcp__browser__navigate', used)
      if (v.block) continue
      allowed++
      if (v.counts) used++
    }
    expect(allowed).toBe(PLAN_EXPLORATION_BUDGET)
  })
})

describe('allStepsComplete (Italian)', () => {
  // Scenario: models answering in Italian must still trigger the end-of-run fallback.
  it('matches affirmative Italian wrap-ups', () => {
    for (const m of ['Ho completato tutti i passi.', 'Tutti i passi sono stati completati', 'tutti i passi eseguiti', 'Il piano è completato', 'piano eseguito']) {
      expect(allStepsComplete(m), m).toBe(true)
    }
  })
  // Scenario: negations and partial progress must not end the execution.
  it('does not match negated or partial phrasing', () => {
    for (const m of ['Non ho completato tutti i passi', 'Ho completato il passo 2', 'Fatto. Il file è pronto.']) {
      expect(allStepsComplete(m), m).toBe(false)
    }
  })
})

describe('applyStepDone', () => {
  const exec = (n = 3, done: number[] = []): PlanState => ({
    mode: 'execute',
    steps: steps(...Array.from({ length: n }, (_, i) => `step ${i + 1}`)).map((s) => ({ ...s, completed: done.includes(s.step) })),
    revision: 1,
  })

  // Scenario: the tool is called with no plan running.
  it('refuses outside execution', () => {
    const s: PlanState = { mode: 'normal', steps: [], revision: 0 }
    expect(applyStepDone(s, 1)).toMatchObject({ outcome: 'not_executing', state: s })
  })
  // Scenario: the model invents a step number.
  it('rejects unknown steps and lists the valid ones', () => {
    const r = applyStepDone(exec(), 9)
    expect(r.outcome).toBe('out_of_range')
    expect(r.reply).toContain('1, 2, 3')
  })
  // Scenario: repeated call is idempotent.
  it('is idempotent for an already completed step', () => {
    const s = exec(3, [1])
    expect(applyStepDone(s, 1)).toMatchObject({ outcome: 'already', state: s })
  })
  // Scenario: normal progress; input state is not mutated and the next open step is named.
  it('marks the step, names the next one and does not mutate', () => {
    const s = exec()
    const r = applyStepDone(s, 1)
    expect(r.outcome).toBe('done')
    expect(r.state.steps.map((x) => x.completed)).toEqual([true, false, false])
    expect(s.steps[0]!.completed).toBe(false)
    expect(r.reply).toContain('Next: step 2')
  })
  // Scenario: out-of-order completion reminds the open earlier steps but does not block.
  it('reminds earlier open steps without blocking', () => {
    const r = applyStepDone(exec(), 3)
    expect(r.outcome).toBe('done')
    expect(r.reply).toContain('earlier steps still open: 1, 2')
  })
  // Scenario: last step closes the plan.
  it('reports all_done when nothing is left open', () => {
    const r = applyStepDone(exec(2, [1]), 2)
    expect(r.outcome).toBe('all_done')
    expect(r.reply).toContain('final summary')
  })
  // Scenario: plan mode must block the tool with a clear reason, not the generic one.
  it('is blocked in plan mode with a specific reason', () => {
    const v = planToolVerdict(PLAN_STEP_TOOL, { step: 1 })
    expect(v.block).toBe(true)
    expect(v.reason).toContain('executing an approved plan')
  })
})

describe('stepReminder', () => {
  const exec = (done: number[]): PlanState => ({
    mode: 'execute',
    steps: steps('a', 'b', 'c').map((x) => ({ ...x, completed: done.includes(x.step) })),
    revision: 1,
  })
  // Scenario: the reminder names the lowest open step and the tool to call.
  it('names the first open step while executing', () => {
    const r = stepReminder(exec([1]))!
    expect(r).toContain('1/3')
    expect(r).toContain('plan_step_done with step=2')
  })
  // Scenario: no reminder outside execution or once every step is done.
  it('is silent when not executing or all done', () => {
    expect(stepReminder({ mode: 'plan', steps: steps('a'), revision: 1 })).toBeUndefined()
    expect(stepReminder(exec([1, 2, 3]))).toBeUndefined()
  })
})
