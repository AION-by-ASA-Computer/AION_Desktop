/**
 * Ready-made ways to call the local API from another program (Hermes, curl, any
 * OpenAI-compatible client).
 *
 * Role: pure text builders for the API tab. Each builder takes the connection (stable URL, model
 * alias and one API key) and returns a snippet; `mask` swaps the key for a placeholder so the
 * snippet can be shown on screen while the Copy button still copies the real one.
 * Used by: ApiTab (and tested in endpointSnippets.test.ts).
 */

/** What a snippet needs: the gateway URL, the model name to request and one API key. */
export interface Conn {
  /** Base URL including `/v1`. */
  baseUrl: string
  /** Value for the request's `model` field (the stable alias works whatever is loaded). */
  model: string
  apiKey: string
}

/** Smallest context window Hermes accepts; it refuses to start a chat below it. */
export const HERMES_MIN_CONTEXT = 64_000

/** What is shown instead of the key when the snippet is only displayed. */
const MASKED = '<key>'

export type SnippetKind = 'hermes' | 'curl' | 'env'

/** Key to print: the real one when copying, a placeholder when displaying. */
const keyFor = (c: Conn, mask: boolean) => (mask ? MASKED : c.apiKey)

/**
 * Hermes: a dedicated config folder, reused between runs. The URL and the key are stable now, so
 * the config can be written once and Hermes does not reinstall its dependencies every time. The
 * key goes in the config on purpose: Hermes reads the model's context window from the server using
 * the configured key, and with `--api-key` on the command line that probe is unauthenticated, so it
 * falls back to 4096 tokens and refuses to start. A separate folder also leaves the user's own
 * Hermes settings alone, and `umask 077` keeps the config private to the user.
 */
export function hermesSnippet(c: Conn, mask: boolean): string {
  return [
    'umask 077',
    'H="$HOME/.aion/hermes"',
    'mkdir -p "$H"',
    'cat > "$H/config.yaml" <<EOF',
    'model:',
    `  default: ${c.model}`,
    '  provider: custom',
    `  base_url: ${c.baseUrl}`,
    `  api_key: ${keyFor(c, mask)}`,
    'EOF',
    'HERMES_HOME="$H" hermes chat',
  ].join('\n')
}

/** curl: one chat completion, to check the endpoint without any client. */
export function curlSnippet(c: Conn, mask: boolean): string {
  return [
    `curl ${c.baseUrl}/chat/completions \\`,
    `  -H "Authorization: Bearer ${keyFor(c, mask)}" \\`,
    '  -H "Content-Type: application/json" \\',
    `  -d '{"model":"${c.model}","messages":[{"role":"user","content":"Hello"}]}'`,
  ].join('\n')
}

/** Environment variables read by most OpenAI-compatible SDKs and tools. */
export function envSnippet(c: Conn, mask: boolean): string {
  return [`export OPENAI_BASE_URL=${c.baseUrl}`, `export OPENAI_API_KEY=${keyFor(c, mask)}`, `export OPENAI_MODEL=${c.model}`].join('\n')
}

export const SNIPPETS: Record<SnippetKind, (c: Conn, mask: boolean) => string> = { hermes: hermesSnippet, curl: curlSnippet, env: envSnippet }
