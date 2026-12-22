/** Tests of the readable form of a command line. */
import { describe, expect, it } from 'vitest'

import { multiLine, oneLine } from './command-text'

describe('command text', () => {
  /** Scenario: each option is on its line with its value, and nothing but white space changes. */
  it('puts one option per line', () => {
    const command = 'npx -y @softeria/ms-365-mcp-server@1 --org-mode --preset mail,files'
    expect(multiLine(command)).toBe('npx -y @softeria/ms-365-mcp-server@1\n  --org-mode\n  --preset mail,files')
    expect(oneLine(multiLine(command))).toBe(command)
  })

  /** Scenario: spaces inside quotes belong to the value; a quote left open does not lose text while typing. */
  it('respects quotes', () => {
    const command = 'node "C:/My  files/a.js" --name "a --b"'
    expect(multiLine(command)).toBe('node "C:/My  files/a.js"\n  --name "a --b"')
    expect(oneLine(multiLine(command))).toBe(command)
    expect(oneLine('npx --x "open')).toBe('npx --x "open')
  })
})
