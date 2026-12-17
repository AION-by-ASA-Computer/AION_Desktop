// @vitest-environment happy-dom
/**
 * Tests of the History-API router store (src/router/history.ts).
 *
 * Scenarios: our own `navigate()`, raw `history.pushState` calls done by chat-ui (which the store
 * must still notice) and unsubscription.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getPathname, getSearch, navigate, subscribeLocation } from './history'

afterEach(() => navigate('/', true))

describe('router history store', () => {
  /** Scenario: a screen calls navigate(); subscribers are told and the snapshot changes. */
  it('notifies subscribers and updates the snapshot on navigate()', () => {
    const onChange = vi.fn()
    const off = subscribeLocation(onChange)
    navigate('/settings/providers?x=1')
    expect(onChange).toHaveBeenCalledTimes(1)
    expect(getPathname()).toBe('/settings/providers')
    expect(getSearch()).toBe('?x=1')
    off()
  })

  /** Scenario: ChatWorkspace-style code calls history.pushState directly. */
  it('also notices raw pushState and replaceState calls', () => {
    const onChange = vi.fn()
    const off = subscribeLocation(onChange)
    history.pushState(null, '', '/models')
    history.replaceState(null, '', '/?thread=abc')
    expect(onChange).toHaveBeenCalledTimes(2)
    expect(getSearch()).toBe('?thread=abc')
    off()
  })

  /** Scenario: a component unmounts; it must not be called afterwards. */
  it('stops notifying after unsubscribe', () => {
    const onChange = vi.fn()
    subscribeLocation(onChange)()
    navigate('/models')
    expect(onChange).not.toHaveBeenCalled()
  })

  /** Scenario: back/forward in the browser. */
  it('notifies on popstate', () => {
    const onChange = vi.fn()
    const off = subscribeLocation(onChange)
    window.dispatchEvent(new PopStateEvent('popstate'))
    expect(onChange).toHaveBeenCalledTimes(1)
    off()
  })
})
