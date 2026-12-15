/**
 * Route table of the local backend: the subset of the AION server HTTP API that chat-ui needs to
 * run a chat in the personal space, answered from pi and the in-memory store.
 *
 * Role: chat-ui's vendor code (`lib/api/*`, `ChatWorkspace`) calls `fetch(apiBase() + path)`.
 * `install.ts` hands every request aimed at our sentinel origin to {@link handleLocalRequest},
 * which matches it here. Response shapes follow the originals in vendor `lib/api/aion.ts`; a path
 * that is not listed answers 404 JSON, which every vendor caller already treats as "feature not
 * available" (the same way it would on an older server). To add a feature, add a route here, never
 * edit the vendor.
 *
 * Used by: `install.ts`.
 */
import type { ChatRequestBody, ChatPrepareStatus, ProfileRow } from '@chat-ui-original/lib/api/aion'
import { piClient } from '../pi/client'
import { buildUiResponse, parseChoice } from '../pi/translate'
import { activeConversationIds, isStreaming, resolveElicitation, startChatStream, stopActiveTurn } from './chatStream'
import {
  LOCAL_PROFILE_SLUG,
  deleteConversation,
  deleteMessage,
  getConversationSummary,
  hasConversation,
  listConversations,
  listMessages,
  renameConversation,
  upsertMessage,
} from './store'

/** What a route handler receives. */
interface RouteContext {
  /** Captured `:param` path segments, already URL-decoded. */
  params: Record<string, string>
  url: URL
  /** Parsed JSON body, or null for bodiless / non-JSON requests. */
  body: unknown
  signal?: AbortSignal
}

type Handler = (ctx: RouteContext) => Response | Promise<Response>

interface Route {
  method: string
  /** Regular expression built from the path pattern, with one named group per `:param`. */
  pattern: RegExp
  handler: Handler
}

/** JSON response helper. */
const json = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })

/** Error response in the server's `{detail}` shape, which vendor callers read. */
const fail = (status: number, detail: string): Response => json({ detail }, status)

/** The parts of pi's model object we read. */
interface PiModel {
  id: string
  provider: string
  name?: string
}

/** Model slug used on the wire: `provider/id` keeps same-named models of two providers apart. */
const slugOf = (m: PiModel) => `${m.provider}/${m.id}`

/**
 * Compile `/a/:id/b` into a matching RegExp. Static segments are escaped; `:name` captures one
 * path segment.
 */
function compile(path: string): RegExp {
  const source = path
    .split('/')
    .map((seg) => (seg.startsWith(':') ? `(?<${seg.slice(1)}>[^/]+)` : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/')
  return new RegExp(`^${source}/?$`)
}

const routes: Route[] = []

/** Register a route. Order matters: a static path must be added before a `:param` sibling. */
function add(method: string, path: string, handler: Handler): void {
  routes.push({ method, pattern: compile(path), handler })
}

// --- identity ----------------------------------------------------------------------------------

// The desktop has no accounts: a fixed local user with no roles or admin access. Without this
// answer chat-ui would treat the user as logged out.
add('GET', '/auth/me', () =>
  json({
    user_id: 'local',
    identifier: 'local',
    display_name: 'AION',
    roles: [],
    groups: [],
    permissions: [],
    admin_access: false,
  }),
)

// --- agents / models ---------------------------------------------------------------------------

// The desktop has a single built-in agent; chat-ui needs at least one profile to send a message.
add('GET', '/profiles', () => {
  const profiles: ProfileRow[] = [{ name: 'AION', slug: LOCAL_PROFILE_SLUG, description: 'AION Desktop' }]
  return json(profiles)
})

// Model list for the composer's model chip, taken from pi (which knows which keys are configured).
add('GET', '/v1/llm-providers', async () => {
  try {
    const [list, state] = await Promise.all([
      piClient.request<{ models: PiModel[] }>({ type: 'get_available_models' }),
      piClient.request<{ model?: PiModel }>({ type: 'get_state' }),
    ])
    const current = state.model ? slugOf(state.model) : null
    return json(
      (list.models ?? []).map((m) => ({
        slug: slugOf(m),
        display_name: m.name || m.id,
        description: m.provider,
        is_default: slugOf(m) === current,
        enabled: true,
      })),
    )
  } catch {
    // pi not running (yet): an empty list makes chat-ui show "no model".
    return json([])
  }
})

// --- chat turn ---------------------------------------------------------------------------------

add('POST', '/v1/chat/stream', ({ body, signal }) =>
  startChatStream(body as ChatRequestBody & { conversation_id?: string }, signal),
)

add('POST', '/v1/chat/stop', async () => {
  await stopActiveTurn()
  return json({ ok: true })
})

// The server pre-warms MCP workers here; pi needs no warm-up, so we are always "ready".
add('POST', '/v1/chat/prepare', () => json({ ok: true }))
add('GET', '/v1/chat/prepare/status', ({ url }) => {
  const status: ChatPrepareStatus = {
    ok: true,
    status: 'ready',
    conversation_id: url.searchParams.get('conversation_id') ?? '',
  }
  return json(status)
})

// Answer to an approval card (a pi `extension_ui_request` shown as an MCP elicitation).
add('POST', '/v1/conversations/:id/elicitations/:eid', async ({ params, body }) => {
  const answer = body as { action: 'accept'; choice: string } | { action: 'decline' }
  // The option value was produced by the translator, so it says which dialog method it answers.
  const decoded = answer.action === 'accept' ? parseChoice(answer.choice) : null
  try {
    await piClient.send(buildUiResponse(params.eid, decoded))
  } catch {
    return fail(410, 'expired')
  }
  // Let the running turn close the card as answered (see Translator.answer).
  if (answer.action === 'accept') resolveElicitation(params.eid, answer.choice)
  return json({ ok: true })
})

// --- conversations -----------------------------------------------------------------------------

// Static `stream-active` first, or `:id` would swallow it.
add('GET', '/chat-ui/conversations/stream-active', () => json({ conversation_ids: activeConversationIds() }))

add('GET', '/chat-ui/conversations', () => json({ data: listConversations() }))

add('GET', '/chat-ui/conversations/:id', ({ params }) => {
  const summary = getConversationSummary(params.id)
  return summary ? json(summary) : fail(404, 'conversation_not_found')
})

add('DELETE', '/chat-ui/conversations/:id', ({ params }) => {
  deleteConversation(params.id)
  return json({ success: true, deleted_ids: [params.id] })
})

// Title changes come as a metadata patch; other metadata keys are accepted and ignored.
add('PATCH', '/chat-ui/conversations/:id/metadata', ({ params, body }) => {
  const patch = (body ?? {}) as { title?: string }
  if (typeof patch.title === 'string') renameConversation(params.id, patch.title)
  return json({ id: params.id, ...patch })
})

add('GET', '/chat-ui/conversations/:id/messages', ({ params }) => {
  // An unknown id is a brand-new chat: an empty transcript, not an error.
  return json({ messages: hasConversation(params.id) ? listMessages(params.id) : [] })
})

// chat-ui saves messages itself in a few paths (interrupted partial answers, edits).
add('POST', '/chat-ui/conversations/:id/messages', ({ params, body }) => {
  const m = body as {
    message_id: string
    role: string
    content: string
    reasoning?: string | null
    timeline?: unknown[]
  }
  upsertMessage(params.id, {
    id: m.message_id,
    role: m.role,
    content: m.content,
    reasoning: m.reasoning ?? undefined,
    timeline: m.timeline as never,
  })
  return json({ saved: true, message_id: m.message_id })
})

add('DELETE', '/chat-ui/conversations/:id/messages/:mid', ({ params }) => {
  deleteMessage(params.id, params.mid)
  return json({ deleted: true })
})

add('GET', '/chat-ui/conversations/:id/stream-status', ({ params }) => json({ active: isStreaming(params.id) }))

/**
 * Answer one intercepted request.
 *
 * @param request the original `Request` (method, URL and body are read from it)
 * @returns the route's response; 404 JSON for an unknown path, 500 JSON if a handler throws, so a
 *   local bug never turns into a network error the vendor code cannot interpret
 */
export async function handleLocalRequest(request: Request): Promise<Response> {
  const url = new URL(request.url)
  const method = request.method.toUpperCase()
  for (const route of routes) {
    if (route.method !== method) continue
    const match = route.pattern.exec(url.pathname)
    if (!match) continue
    const params = Object.fromEntries(
      Object.entries(match.groups ?? {}).map(([k, v]) => [k, decodeURIComponent(v)]),
    )
    // Bodies are JSON everywhere in this API; a missing or invalid body simply becomes null.
    const body = method === 'GET' || method === 'DELETE' ? null : await request.json().catch(() => null)
    try {
      return await route.handler({ params, url, body, signal: request.signal })
    } catch (err) {
      console.error('[aion-desktop] local backend route failed', method, url.pathname, err)
      return fail(500, String(err instanceof Error ? err.message : err))
    }
  }
  return fail(404, 'not_available_in_desktop')
}
