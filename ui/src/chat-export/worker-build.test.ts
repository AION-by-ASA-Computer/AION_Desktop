/**
 * Test that the export worker can start in the app.
 *
 * Why: the other tests run the layout in Node, while the app runs the bundle made for browsers, where a library
 * may pick a variant that needs a page (`document`). A worker has none, and every export would fail.
 */
import path from 'node:path'
import { createContext, Script } from 'node:vm'
import { build } from 'vite'
import { expect, it } from 'vitest'

const uiDir = path.resolve(import.meta.dirname, '../..')

/** Scenario: the worker, bundled with the real configuration, loads and listens where there is no page. */
it('starts without a page', async () => {
  const result = await build({
    root: uiDir,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      // One file, as the app builds its workers.
      rolldownOptions: { output: { codeSplitting: false } },
      lib: { entry: path.join(uiDir, 'src/chat-export/pdf.worker.ts'), formats: ['iife'], name: 'pdfWorker', fileName: 'worker' },
    },
  })
  const [{ output }] = result as unknown as { output: { code: string }[] }[]
  // Only what a worker offers to code that is loading: no `window`, no `document`.
  const scope: Record<string, unknown> = {
    console, setTimeout, clearTimeout, TextDecoder, TextEncoder, URL, Blob, atob, btoa, performance, queueMicrotask,
  }
  scope.self = scope
  new Script(output[0].code).runInContext(createContext(scope))
  expect(scope.onmessage).toBeTypeOf('function')
}, 60_000)
