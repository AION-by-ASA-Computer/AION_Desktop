/** Covers the merge of pi's models with downloaded local models and the local/cloud split. */
import { describe, expect, it } from 'vitest'
import type { ModelOption } from '@/domain/entities'
import { groupByWhere, isLocalProvider, mergeModels, resolveModel, type ReadyLocal } from './model-groups'

const pi = (provider: string, id: string): ModelOption => ({
  slug: `${provider}/${id}`, display_name: id, description: provider, is_default: false, enabled: true,
})
const ready = (over: Partial<ReadyLocal>): ReadyLocal => ({
  model_id: 'm', quant_id: 'q', name: 'M', engine_installed: true, launchable: true, running: false, ...over,
})

describe('model groups', () => {
  const up = { state: 'ready', model_id: 'm' }

  it('recognises local providers', () => {
    expect(isLocalProvider('aion-local')).toBe(true)
    // Only the Hub engine is local: pi's own llama provider and remote connections are not.
    expect(isLocalProvider('llama.cpp')).toBe(false)
    expect(isLocalProvider('aion-remote-compat-c18fbccf')).toBe(false)
    expect(isLocalProvider('anthropic')).toBe(false)
  })

  it('shows the running model once, with the catalog name, even if the ready list is stale', () => {
    const merged = mergeModels([pi('aion-local', 'tech-id')], [ready({ running: false, name: 'Nice name' })], up)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ kind: 'local', running: true, display_name: 'Nice name' })
  })

  it('drops pi\'s own-engine entry when no engine is running (stale models.json)', () => {
    const merged = mergeModels([pi('aion-local', 'm')], [ready({ name: 'M' })], { state: 'stopped', model_id: null })
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ slug: 'local:m/q', running: false })
    expect(merged[0].localStart).toBeDefined()
  })

  it('keeps a running model visible while pi does not list it', () => {
    const merged = mergeModels([], [ready({ running: true })], up)
    expect(merged).toHaveLength(1)
    expect(merged[0]).toMatchObject({ running: true })
    expect(merged[0].localStart).toBeDefined()
  })

  it('offers a stopped local model as startable, disabled when its engine is missing', () => {
    const merged = mergeModels([pi('anthropic', 'sonnet')], [ready({}), ready({ model_id: 'x', engine_installed: false })], null)
    const { local, cloud } = groupByWhere(merged)
    expect(cloud.map((m) => m.slug)).toEqual(['anthropic/sonnet'])
    expect(local[0].localStart).toEqual({ modelId: 'm', quantId: 'q' })
    expect(local[1].enabled).toBe(false)
    expect(local[1].unavailableReason).toBe('engine_missing')
  })

  it('resolves the model to use: stored if offered, else default, else first usable', () => {
    const list = [pi('aion-local', 'a'), { ...pi('aion-remote-compat-c18fbccf', 'b'), is_default: true }]
    expect(resolveModel('aion-local/a', list)).toBe('aion-local/a')
    expect(resolveModel('custom/gone', list)).toBe('aion-remote-compat-c18fbccf/b')
    expect(resolveModel(null, [pi('aion-local', 'a')])).toBe('aion-local/a')
    // Loading: keep the stored choice; stopped local models are never a fallback.
    expect(resolveModel('x/y', [])).toBe('x/y')
    expect(resolveModel('x/y', [{ ...pi('local', 'm'), slug: 'local:m/q', localStart: { modelId: 'm', quantId: 'q' } }])).toBeNull()
  })
})
