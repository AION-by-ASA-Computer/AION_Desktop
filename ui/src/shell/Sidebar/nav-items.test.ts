/** Tests of the flag-gated sidebar navigation entries and of the desktop nav active-state rule. */
import { describe, expect, it } from 'vitest'
import { features, type ShellFeatures } from '@/shell/features'
import { DESKTOP_NAV, isNavActive } from './desktop-nav'
import { sidebarNavItems } from './nav-items'

describe('sidebarNavItems', () => {
  /** Scenario: this build ships with every optional section off, so the web nav links are hidden. */
  it('is empty with the shipped flags', () => {
    expect(sidebarNavItems(features)).toEqual([])
  })

  /** Scenario: flipping a flag reveals its link in the web sidebar's order. */
  it('lists the enabled sections in order', () => {
    const all: ShellFeatures = { integrations: true, schedules: true, profiles: true, projects: true }
    expect(sidebarNavItems(all).map((i) => i.href)).toEqual(['/integrations', '/schedules', '/profiles', '/projects'])
    expect(sidebarNavItems({ ...features, projects: true }).map((i) => i.section)).toEqual(['projects'])
  })
})

describe('desktop nav', () => {
  /** Scenario: the native section always offers Models, Settings and Debug. */
  it('exposes the three desktop entries', () => {
    expect(DESKTOP_NAV.map((i) => i.href)).toEqual(['/models', '/settings', '/debug'])
  })

  /** Scenario: a sub-route keeps its parent highlighted, a prefix-sharing sibling does not. */
  it('marks an entry active on its route and sub-routes only', () => {
    expect(isNavActive('/settings', '/settings')).toBe(true)
    expect(isNavActive('/settings/providers', '/settings')).toBe(true)
    expect(isNavActive('/settingsx', '/settings')).toBe(false)
    expect(isNavActive('/c/abc', '/models')).toBe(false)
  })
})
