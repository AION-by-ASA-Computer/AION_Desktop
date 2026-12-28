// @vitest-environment happy-dom
/**
 * Render tests of the projects page against the in-memory `projects` port: the first run with its examples, the creation
 * dialog, a new chat from a poster and the deletion confirmed by typing the name.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createAppData, type AppData } from '@/data'
import { DataProvider } from '@/data/DataProvider'
import { t } from '@/i18n/i18n-store'
import { navigate } from '@/router'
import ProjectsPage from './ProjectsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
let data: AppData

const mount = () =>
  act(async () =>
    root.render(
      <DataProvider value={data}>
        <ProjectsPage />
      </DataProvider>,
    ),
  )
const press = (selector: string) => act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
/** Types into a controlled React input. */
const type = (selector: string, value: string) =>
  act(async () => {
    const input = document.querySelector<HTMLInputElement>(selector)!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  localStorage.clear()
  navigate('/projects')
  data = createAppData()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('ProjectsPage', () => {
  // Scenario: no project yet → an example opens the dialog filled; creating it lands on the project page.
  it('creates a project from an example', async () => {
    await mount()
    await press('.po-ex')
    const name = t('desktop.projects.examples.report.name')
    expect(document.querySelector<HTMLInputElement>('[role="dialog"] input')!.value).toBe(name)
    await press('[role="dialog"] button[type="submit"]')
    const [project] = await data.projects.list()
    expect(project!.name).toBe(name)
    expect(window.location.pathname).toBe(`/projects/${project!.slug}`)
  })

  // Scenario: the colour picked while creating a project is stored; without a pick, the one shown is.
  it('stores the colour of a new project', async () => {
    await mount()
    await press('.po-ex')
    await press(`[role="radio"][aria-label="${t('desktop.agents.colors.plum')}"]`)
    await press('[role="dialog"] button[type="submit"]')
    expect((await data.projects.list())[0]!.color).toBe('plum')
  })

  // Scenario: "New chat" on a poster opens a chat that already belongs to the project.
  it('starts a chat in the project', async () => {
    await data.projects.create({ name: 'Acme' })
    await mount()
    expect(host.querySelector('h2')?.textContent).toBe('Acme')
    await press('.ag-btn.go')
    expect(window.location.pathname).toMatch(/^\/c\/.+/)
  })

  // Scenario: the menu deletes only after the name has been typed.
  it('deletes a project after its name is typed', async () => {
    await data.projects.create({ name: 'Acme' })
    await mount()
    await press('[aria-haspopup="menu"]')
    await press('[role="menuitem"].del')
    expect(document.querySelector<HTMLButtonElement>('dialog button[type="submit"]')!.disabled).toBe(true)
    await type('#pj-del-name', 'Acme')
    await press('dialog button[type="submit"]')
    expect(await data.projects.list()).toHaveLength(0)
    expect(host.textContent).toContain(t('desktop.projects.first_title'))
  })
})
