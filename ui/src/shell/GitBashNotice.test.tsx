// @vitest-environment happy-dom
/**
 * Tests of the Git Bash notice against a mocked Tauri IPC: it stays hidden where Git Bash is not
 * needed or is present, shows (with the download button) when it is missing, can be dismissed for
 * good and can re-check after the user installed Git. Rendered with react-dom + `act` (no
 * testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { GitBashStatus } from '@/data/adapters/shell/ipc'
import { t } from '@/i18n/i18n-store'
import { GIT_BASH_DISMISSED_KEY, GitBashNotice } from './GitBashNotice'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const URL = 'https://git-scm.com/download/win'
const status = (over: Partial<GitBashStatus>): GitBashStatus => ({ required: true, found: false, path: null, download_url: URL, ...over })

let root: Root
let host: HTMLElement
/** Commands the mocked shell received, in order. */
let calls: { cmd: string; args: unknown }[]

/** Serves `git_bash_status` with the answers in `answers` (the last one repeats) and records every call. */
function shell(...answers: GitBashStatus[]) {
  let n = 0
  mockIPC((cmd, args) => {
    calls.push({ cmd, args })
    if (cmd === 'git_bash_status') return answers[Math.min(n++, answers.length - 1)]
    return null
  })
}

/** Mounts the notice and lets the mocked IPC answer. */
const mount = () =>
  act(async () => {
    root.render(<GitBashNotice />)
  })

/** The button with the given label. */
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)

beforeEach(() => {
  localStorage.clear()
  calls = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  clearMocks()
})

describe('GitBashNotice', () => {
  /** Scenario: macOS/Linux (`required: false`) and Windows with Git Bash installed show nothing. */
  it('stays hidden when bash is not needed or is present', async () => {
    shell(status({ required: false }))
    await mount()
    expect(host.textContent).toBe('')
    await act(async () => root.unmount())
    root = createRoot(host)
    shell(status({ found: true, path: 'C:/Program Files/Git/bin/bash.exe' }))
    await mount()
    expect(host.textContent).toBe('')
  })

  /** Scenario: Windows without Git Bash: the notice appears and the download button opens Git's page. */
  it('shows the notice and opens the download page when bash is missing', async () => {
    shell(status({}))
    await mount()
    expect(host.textContent).toContain(t('desktop.gitBash.title'))
    await act(async () => button(t('desktop.gitBash.download'))!.click())
    const open = calls.find((c) => c.cmd === 'plugin:opener|open_url')
    expect(open?.args).toMatchObject({ url: URL })
  })

  /** Scenario: dismissing hides the notice and remembers it, so the next launch does not ask again. */
  it('remembers a dismissal', async () => {
    shell(status({}))
    await mount()
    await act(async () => button(t('desktop.gitBash.dismiss'))!.click())
    expect(host.textContent).toBe('')
    expect(localStorage.getItem(GIT_BASH_DISMISSED_KEY)).toBe('1')
    await act(async () => root.unmount())
    root = createRoot(host)
    calls = []
    await mount()
    expect(host.textContent).toBe('')
    expect(calls.filter((c) => c.cmd === 'git_bash_status')).toHaveLength(0)
  })

  /** Scenario: after installing Git the user clicks "check again" and the notice disappears. */
  it('re-checks on demand', async () => {
    shell(status({}), status({ found: true, path: 'C:/Git/bin/bash.exe' }))
    await mount()
    expect(host.textContent).toContain(t('desktop.gitBash.title'))
    await act(async () => button(t('desktop.gitBash.recheck'))!.click())
    expect(host.textContent).toBe('')
  })
})
