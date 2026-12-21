// @vitest-environment happy-dom
/**
 * Tests of `usePlanState`: the per-chat plan snapshot is fed by plan chunks, mirrored to the conversation
 * metadata, restored from it on open, and cleared by a `status: "none"` snapshot. Also covers the pure
 * `parsePlanSnapshot` validator. Rendered with react-dom + `act`.
 */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import type { ConversationSummary } from '@/domain/entities'
import type { ChatChunk } from '@/domain/sse/types'
import { endsPlanMode, PLAN_METADATA_KEY, parsePlanSnapshot, usePlanState, type PlanStateApi } from './usePlanState'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let api: PlanStateApi
const updateMetadata = vi.fn(async () => {})

function Probe({ conversation }: { conversation: ConversationSummary | null }) {
  const a = usePlanState('c1', conversation, false)
  useEffect(() => {
    api = a
  })
  return null
}

async function mount(conversation: ConversationSummary | null = null) {
  const data = createAppData()
  data.conversations.updateMetadata = updateMetadata
  await act(async () => {
    root.render(
      <DataProvider value={data}>
        <Probe conversation={conversation} />
      </DataProvider>,
    )
  })
}

const chunk = (status: 'review' | 'executing' | 'done' | 'none', revision = 1): ChatChunk => ({
  type: 'plan_execution',
  mode: 'plan',
  status,
  revision,
  steps: status === 'none' ? [] : [{ step: 1, text: 'a', completed: false }],
})

beforeEach(() => {
  updateMetadata.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('usePlanState', () => {
  /** Scenario: a plan chunk sets the snapshot and persists it; other chunks are ignored. */
  it('keeps and persists the latest plan snapshot', async () => {
    await mount()
    expect(api.plan).toBeNull()
    await act(async () => void api.ingest({ type: 'turn_started' } as ChatChunk))
    expect(api.plan).toBeNull()
    await act(async () => void api.ingest([chunk('review', 1), chunk('review', 2)]))
    expect(api.plan?.revision).toBe(2)
    expect(updateMetadata).toHaveBeenCalledWith('c1', { [PLAN_METADATA_KEY]: expect.objectContaining({ status: 'review', revision: 2 }) })
  })

  /** Scenario: `status: "none"` clears the plan (and the stored copy). */
  it('clears the plan on a "none" snapshot', async () => {
    await mount()
    await act(async () => void api.ingest(chunk('review')))
    await act(async () => void api.ingest(chunk('none')))
    expect(api.plan).toBeNull()
    expect(updateMetadata).toHaveBeenLastCalledWith('c1', { [PLAN_METADATA_KEY]: null })
  })

  /** Scenario: a reopened chat restores the stored snapshot before any turn. */
  it('restores the snapshot from the conversation metadata', async () => {
    const stored = { mode: 'plan', status: 'review', revision: 4, steps: [{ step: 1, text: 'x', completed: false }] }
    await mount({ id: 'c1', metadata: { [PLAN_METADATA_KEY]: stored } } as unknown as ConversationSummary)
    expect(api.plan?.revision).toBe(4)
  })
})

describe('parsePlanSnapshot', () => {
  /** Scenario: junk metadata never becomes a plan. */
  it('rejects invalid values', () => {
    expect(parsePlanSnapshot(null)).toBeNull()
    expect(parsePlanSnapshot({ status: 'none', steps: [] })).toBeNull()
    expect(parsePlanSnapshot({ status: 'review', steps: 'x' })).toBeNull()
  })
})

// Regression (18/12): the "no plan" snapshot published when Plan Mode starts must not switch the
// composer chip back to Normale; only a finished plan does.
describe('endsPlanMode', () => {
  it('is true only for a done snapshot', () => {
    expect(endsPlanMode(null)).toBe(false)
    expect(endsPlanMode(undefined)).toBe(false)
    expect(endsPlanMode({ mode: 'plan', status: 'review', steps: [], revision: 1 })).toBe(false)
    expect(endsPlanMode({ mode: 'execute', status: 'executing', steps: [], revision: 2 })).toBe(false)
    expect(endsPlanMode({ mode: 'normal', status: 'done', steps: [], revision: 3 })).toBe(true)
  })
  it('a cleared-plan chunk yields a snapshot that keeps Plan Mode', async () => {
    await mount()
    let snapshot: ReturnType<PlanStateApi['ingest']>
    await act(async () => {
      snapshot = api.ingest(chunk('none', 0))
    })
    expect(snapshot!).toBeNull()
    expect(endsPlanMode(snapshot!)).toBe(false)
  })
})
