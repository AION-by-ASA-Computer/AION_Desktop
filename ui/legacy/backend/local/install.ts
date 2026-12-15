/**
 * Installs the local backend into the WebView: a `window.fetch` wrapper plus the placeholder
 * identity chat-ui expects.
 *
 * Role: the vendored chat-ui talks to its server only through `fetch(apiBase() + path)`. Our
 * `apiBase()` shim (`shims/lib-config.ts`) returns {@link LOCAL_BACKEND_ORIGIN}; this wrapper
 * answers every request to that origin from `routes.ts` (pi + in-memory store) and lets any other
 * request (fonts, Tauri assets, Vite dev client) through untouched. That keeps the vendor code
 * 100% unmodified and automatically follows its updates: new vendor calls to an unknown path get a
 * clean 404 instead of a network error.
 *
 * Called once from `main.tsx`, before React renders.
 */
import { setStoredAuth } from '@/lib/auth/storage'
import { handleLocalRequest } from './routes'
import { LOCAL_BACKEND_ORIGIN } from '../../shims/lib-config'

/**
 * Non-secret placeholder identity. chat-ui gates its data loading on `token && userId`; the
 * desktop has no login, so we satisfy the gate with fixed values. The token is NOT a credential:
 * the local backend ignores it, and real secrets (provider keys) live only in the OS keychain
 * (docs/architettura.md, "Segreti").
 */
const LOCAL_TOKEN = 'aion-desktop-local'
const LOCAL_USER_ID = 'local'

let installed = false

/** Wrap `window.fetch` and seed the placeholder identity. Idempotent (HMR-safe). */
export function installLocalBackend(): void {
  if (installed) return
  installed = true

  setStoredAuth(LOCAL_TOKEN, LOCAL_USER_ID)

  const realFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // Build a Request so method, URL, headers, body and signal are normalised in one place.
    const request = new Request(input, init)
    if (!request.url.startsWith(LOCAL_BACKEND_ORIGIN)) return realFetch(input, init)
    return handleLocalRequest(request)
  }
}
