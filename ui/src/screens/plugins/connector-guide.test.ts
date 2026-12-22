/** Tests of the connector guides: they must match what the shell asks for and what the app may open. */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

import en from '@/i18n/locales/en.json'
import it_ from '@/i18n/locales/it.json'
import { CONNECTOR_GUIDES, GOOGLE_PERSONAL_SETUP, MICROSOFT_BASE_SCOPES, PERMISSION_GUIDES } from './connector-guide'

/** Reads a file of the shell; vitest runs in `ui/`. */
const shell = (path: string) => readFileSync(resolve(process.cwd(), '../src-tauri', path), 'utf8')

describe('connector guides', () => {
  /** Scenario: the shell asks for a basic permission the guide does not tell to add: sign-in would fail. */
  it('list the basic permissions the shell asks for', () => {
    const scopes = /const MICROSOFT_BASE_SCOPES: &str = "([^"]+)"/.exec(shell('src/connectors/oauth.rs'))![1]
    expect(scopes.split(' ').sort()).toEqual([...MICROSOFT_BASE_SCOPES].sort())
  })

  /** Scenario: a step links to a site the shell refuses to open: the click would do nothing. */
  it('link only to consoles the shell may open', () => {
    const allowed = [...shell('capabilities/default.json').matchAll(/"url": "([^"]+)\*"/g)].map((m) => m[1])
    const urls = [GOOGLE_PERSONAL_SETUP, ...[...Object.values(CONNECTOR_GUIDES), ...Object.values(PERMISSION_GUIDES)].flat().flatMap((step) => step.url ?? [])]
    for (const url of urls) expect(allowed.some((prefix) => url.startsWith(prefix))).toBe(true)
  })

  /** Scenario: a step has no words in one of the languages: the key would show on screen. */
  it('have their text in both languages', () => {
    for (const locale of [en, it_]) {
      const guide = locale.desktop.plugins.connector.guide as Record<string, Record<string, string>>
      for (const [id, steps] of [...Object.entries(CONNECTOR_GUIDES), ...Object.entries(PERMISSION_GUIDES)]) {
        for (const { key } of steps) {
          expect(guide[id][`${key}Title`]).toBeTruthy()
          expect(guide[id][`${key}Text`]).toBeTruthy()
        }
      }
    }
  })
})
