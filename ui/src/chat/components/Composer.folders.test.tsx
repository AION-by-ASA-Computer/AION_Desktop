// @vitest-environment happy-dom
/**
 * Tests of the attached-folder part of `Composer`: the "+" menu entry, the chip that stays for the whole
 * chat (it is not an upload, so sending does not clear it) and its removal.
 * The permissions come from the real `useChatPermissions` over the in-memory port, which stands in for the
 * shell and its system dialog. Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Composer } from '@/chat/components/Composer'
import { useChatPermissions } from '@/chat/useChatPermissions'
import { createAppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { createMemoryPermissions } from '@/data/adapters/store/permissions'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const onSend = vi.fn()
const onSettingsChange = vi.fn()
/** Path the fake system dialog returns; null stands for a closed dialog. */
let picked: string | null

/** The composer with the real permissions hook and inert everything else. */
function Harness() {
  const permissions = useChatPermissions('c1')
  return (
    <Composer
      streaming={false}
      settings={{ model: null, thinkingEnabled: false, effort: 'medium', toolsView: 'compact', agentMode: 'normal' }}
      onSettingsChange={onSettingsChange}
      models={[]}
      modelsLoading={false}
      startingModelSlug={null}
      modelError={null}
      onChooseModel={async () => null}
      agent={{ agents: [], active: undefined, defaultSlug: 'local', error: null, choose: () => {}, setDefault: () => {} }}
      permissions={permissions}
      contextBudget={null}
      attachments={{
        items: [],
        rejected: { unsupported: 0, notReadable: 0 },
        blocked: false,
        add: () => {},
        retry: () => {},
        remove: () => {},
        clear: () => {},
        forTurn: () => ({ chips: [], images: [] }) as never,
      }}
      onSend={onSend}
      onStop={() => {}}
    />
  )
}

/** Clicks the button whose text or accessible name contains `name`. */
async function click(name: string) {
  const button = [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').includes(name))
  if (!button) throw new Error(`no button "${name}"`)
  await act(async () => button.click())
}

beforeEach(async () => {
  vi.clearAllMocks()
  picked = '/Users/me/work/my-site'
  const data = { ...createAppData(), permissions: createMemoryPermissions({ pick: async () => picked }) }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () =>
    root.render(
      <DataProvider value={data}>
        <Harness />
      </DataProvider>,
    ),
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('Composer attached folders', () => {
  /** Scenario: the folder is attached from the "+" menu and shows as a chip named after it, path in the tooltip. */
  it('attaches a folder from the plus menu and shows a chip', async () => {
    await click(t('chat.tools.plus_tooltip'))
    await click(t('desktop.permissions.attachFolder'))
    const chip = [...host.querySelectorAll('span')].find((s) => s.textContent?.startsWith('my-site'))
    expect(chip).toBeDefined()
    expect(chip?.closest('[title]')?.getAttribute('title')).toContain('/Users/me/work/my-site')
  })

  /** Scenario: the dialog is closed without choosing: no chip appears. */
  it('shows no chip when the dialog is closed', async () => {
    picked = null
    await click(t('chat.tools.plus_tooltip'))
    await click(t('desktop.permissions.attachFolder'))
    expect(host.textContent).not.toContain('my-site')
  })

  /** Scenario: the folder belongs to the chat, not to the message: it stays after sending, until removed. */
  it('keeps the chip after sending and removes it on demand', async () => {
    await click(t('chat.tools.plus_tooltip'))
    await click(t('desktop.permissions.attachFolder'))

    const textarea = host.querySelector('textarea')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'ciao')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onSend).toHaveBeenCalledWith('ciao')
    expect(host.textContent).toContain('my-site')

    await click(t('desktop.permissions.detachFolder', { name: 'my-site' }))
    expect(host.textContent).not.toContain('my-site')
  })
})

describe('Composer agent mode in the "+" menu', () => {
  /** Scenario: the mode is no longer a pill in the composer; it lives in the "+" menu and choosing Piano reports `agentMode: 'plan'`. */
  it('reports the chosen agent mode from the plus menu', async () => {
    // Closed menu: no mode control in the composer.
    expect(host.textContent).not.toContain(t('chat.agent_mode.plan'))
    await click(t('chat.tools.plus_tooltip'))
    await click(t('chat.agent_mode.label'))
    await click(t('chat.agent_mode.plan'))
    expect(onSettingsChange).toHaveBeenCalledWith({ agentMode: 'plan' })
  })
})
