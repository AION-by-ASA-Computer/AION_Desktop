/** Endpoint snippets: what is shown never contains the key, what is copied does. */
import { describe, expect, it } from 'vitest'
import { SNIPPETS, type Conn } from './endpointSnippets'

const conn: Conn = { baseUrl: 'http://127.0.0.1:11500/v1', model: 'aion-local', apiKey: 'sk-aion-abc123secret' }

describe('endpoint snippets', () => {
  // Scenario: a snippet is displayed on screen (masked) and then copied (real key).
  it('hide the key when displayed and include it when copied', () => {
    for (const build of Object.values(SNIPPETS)) {
      expect(build(conn, true)).not.toContain(conn.apiKey)
      expect(build(conn, false)).toContain(conn.apiKey)
    }
  })

  // Scenario: every snippet points at the stable URL and the stable model alias.
  it('carry the stable URL and model name', () => {
    for (const build of Object.values(SNIPPETS)) {
      const text = build(conn, false)
      expect(text).toContain(conn.baseUrl)
      expect(text).toContain(conn.model)
    }
  })

  // Scenario: Hermes only finds the model's context size when the key is in its config.
  it('give Hermes the key through its config so the context probe is authenticated', () => {
    const text = SNIPPETS.hermes(conn, false)
    expect(text).toContain(`api_key: ${conn.apiKey}`)
    expect(text).not.toContain('--api-key')
  })

  // Scenario: the Hermes config holds a secret, so it must be created readable by the user only
  // and in a folder that is reused between runs (the key and URL no longer change).
  it('keep the Hermes config private and reusable', () => {
    const text = SNIPPETS.hermes(conn, false)
    expect(text.split('\n')[0]).toBe('umask 077')
    expect(text).toContain('$HOME/.aion/hermes')
    expect(text).not.toContain('mktemp')
  })
})
