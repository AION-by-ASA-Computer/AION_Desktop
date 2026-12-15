/**
 * Replacement of chat-ui's `@/lib/config` (aliased in vite.config.ts).
 *
 * Role: chat-ui builds backend URLs from `apiBase()`, defaulting to `http://localhost:8001`.
 * The desktop app has no such server. We return a non-routable sentinel origin on purpose: the
 * local backend (`backend/local/install.ts`) wraps `window.fetch` and answers every request to
 * this origin from pi and an in-memory store. Anything it does not know answers 404 JSON, and if
 * the wrapper were missing the request would fail loudly instead of reaching an unrelated
 * local server.
 */

/** Origin that never resolves (RFC 2606 `.invalid` TLD); owned by the local fetch backend. */
export const LOCAL_BACKEND_ORIGIN = 'http://aion-desktop-no-backend.invalid'
const NO_BACKEND_ORIGIN = LOCAL_BACKEND_ORIGIN

/** Base URL of the AION HTTP API; in the desktop shell it is served by the local backend. */
export function apiBase(): string {
  return NO_BACKEND_ORIGIN
}

/** Same-origin absolute variant of {@link apiBase}; kept because chat-ui exports it. */
export function absoluteApiBase(): string {
  return apiBase()
}

/** OAuth callback URL of the AION server; unused in the desktop app, kept for export parity. */
export function oauthCallbackRedirectUri(): string {
  return `${NO_BACKEND_ORIGIN}/v1/integrations/oauth/callback`
}

/** Base URL of the AION admin UI; there is none locally, so the sentinel is returned. */
export function adminUiBase(): string {
  return NO_BACKEND_ORIGIN
}
