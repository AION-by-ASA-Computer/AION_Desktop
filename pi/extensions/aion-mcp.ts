/**
 * aion-mcp: runs the MCP servers of the plugins the chat's agent uses.
 *
 * Role: pi has built-in MCP support (connections, tools, OAuth, `/mcp`). The shell starts pi with
 * `--no-mcp` and this extension runs pi's own implementation, `createMcpExtension`, with two
 * options that change WHO feeds it:
 *
 *  - `loadConfig` returns no servers: nothing is read from `mcp.json` files, the only servers are
 *    the ones the agent's plugins declare (a file in the user's home cannot add one);
 *  - `credentials` keeps the OAuth tokens in memory and hands every change to the shell, which
 *    stores it in the OS keychain (pi's default would write `mcp-auth.json` in clear text).
 *
 * The servers themselves are registered from the `input` event, i.e. right before each message:
 * pi is ONE process for every chat, so which servers exist depends on the agent about to answer.
 * The shell (`src-tauri/src/mcp_bridge.rs`) says which ones, already resolved: it fills in the
 * values the user typed for the plugin, including secrets, which therefore never touch a file
 * pi or a plugin could read.
 *
 * Private channel: this extension cannot talk to the shell directly, so it calls
 * `ctx.ui.input("aion-mcp:<nonce>", <JSON request>)`. The shell recognises the title, does not
 * forward the request to the WebView and answers with a JSON string. The nonce is random per pi
 * process, comes in the environment and is removed from it as soon as it is read: a plugin's
 * server or a script written by the model never sees it, so it cannot forge a request.
 *
 * Also here:
 *  - tool confirmation: every MCP tool that does not declare `readOnlyHint` asks the user first
 *    (once / always for this agent / deny), unless that agent already allowed it for ever;
 *  - the `/aion-mcp` command, which the plugins page uses to check a server, sign in or out and
 *    list its tools. It reuses pi's `/mcp` handler and reports the outcome over the channel.
 *
 * Failure policy: nothing in here may stop a chat. Every handler catches its errors; a server that
 * cannot start is reported as a status line and simply missing from the tools.
 *
 * Loaded by the shell with `--extension` (`rpc_command` in `src-tauri/src/pi.rs`, which embeds this
 * source in the binary). pi reloads extensions when the chat changes, so state that must survive
 * a reload lives on `globalThis`.
 */
import { createMcpExtension } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Title prefix of a channel request; the shell matches it together with the nonce. */
const CHANNEL_PREFIX = "aion-mcp:";
/** Environment variable the shell passes the nonce in. */
const NONCE_ENV = "AION_MCP_NONCE";

/** Options of the confirmation question. The WebView treats the one starting with "Deny" as a refusal. */
const ALLOW_ONCE = "Allow once";
const ALLOW_ALWAYS = "Always allow for this agent";
const DENY = "Deny";

/** How long `/aion-mcp` waits for a server that is still starting: 40 × 500 ms. */
const STATUS_POLLS = 40;
const STATUS_POLL_MS = 500;
/** Longest argument text shown in a confirmation. */
const ARGS_PREVIEW_CHARS = 600;

/** A saved OAuth state and the server URL it belongs to (a token must never be sent to another URL). */
interface OauthEntry {
  url: string;
  state: unknown;
}

/** State shared by every load of this extension in the pi process. */
interface Shared {
  /** The channel nonce, read once from the environment. */
  nonce: string;
  /** OAuth state by pi server name. */
  oauth: Map<string, OauthEntry>;
  /** Saves that could not be sent yet because no context was available. */
  unsent: Map<string, string | null>;
  /** Stops the sign-in in progress, if any. */
  cancelLogin?: () => void;
}

const g = globalThis as unknown as { __aionMcp?: Shared };

/** Reads the nonce the first time and removes it from the environment, so nothing spawned later inherits it. */
function shared(): Shared | undefined {
  if (!g.__aionMcp) {
    const nonce = process.env[NONCE_ENV];
    delete process.env[NONCE_ENV];
    if (!nonce) return undefined;
    g.__aionMcp = { nonce, oauth: new Map(), unsent: new Map() };
  }
  return g.__aionMcp;
}

/** What the shell sends back for one server (see `describe` in `mcp_bridge.rs`). */
interface ServerReply {
  name: string;
  plugin: string;
  server: string;
  config?: Record<string, unknown>;
  problem?: { code: string; detail?: string };
}

/** The reply to a channel request: `ok` plus the fields of the operation. */
interface Reply {
  ok: boolean;
  error?: string;
  servers?: ServerReply[];
  oauth?: Record<string, string>;
  allowed?: string[];
}

/** Server action reported to the shell, see `mcp_action` in `mcp_bridge.rs`. */
interface ActionResult {
  ok: boolean;
  message: string;
  status: string;
  tools: { name: string; description: string; readOnly: boolean }[];
}

export default function aionMcp(pi: ExtensionAPI) {
  const state = shared();
  // No nonce: pi was started by hand, not by the app. There is no shell to ask, so no MCP at all.
  if (!state) return;
  const sh: Shared = state;

  /** The newest context seen: lets code that runs outside an event (token saves) use the channel. */
  let lastCtx: any;
  /** Servers this load registered, by name, with the config text they were registered with. */
  const registered = new Map<string, string>();
  /** Tools the active agent allowed for ever, as `<server>/<tool>`. */
  let allowed = new Set<string>();
  /** Names of every server the shell told us about (to split `mcp__<server>__<tool>`). */
  const known = new Set<string>();
  /** Problems already shown, so a broken server is reported once and not at every message. */
  const reported = new Set<string>();

  /** Sends one request on the private channel. Never throws; failures come back as `ok: false`. */
  async function ask(ctx: any, request: Record<string, unknown>): Promise<Reply> {
    try {
      const raw: string | undefined = await ctx.ui.input(CHANNEL_PREFIX + sh.nonce, JSON.stringify(request));
      if (!raw) return { ok: false, error: "no answer from the app" };
      return JSON.parse(raw) as Reply;
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }

  /** Sends the OAuth saves that were waiting for a context. */
  function flushUnsent(ctx: any) {
    for (const [name, value] of [...sh.unsent]) {
      sh.unsent.delete(name);
      void ask(ctx, value === null ? { op: "oauth_remove", name } : { op: "oauth_save", name, value });
    }
  }

  /** Persists (or, with `null`, forgets) the OAuth state of a server in the shell's keychain. */
  function persist(name: string, value: string | null) {
    sh.unsent.set(name, value);
    if (lastCtx) flushUnsent(lastCtx);
  }

  /** The OAuth store pi uses. In memory for reads (pi reads synchronously), written through to the shell. */
  const credentials = {
    forServer: (name: string, url: string) => ({
      // A token saved for another URL is never reused: a plugin update may have moved the server.
      load: () => {
        const entry = sh.oauth.get(name);
        return entry && entry.url === url ? entry.state : undefined;
      },
      save: (next: unknown) => {
        sh.oauth.set(name, { url, state: next });
        persist(name, JSON.stringify({ url, state: next }));
      },
      // One pi process, one chat at a time: there is nobody to lock against.
      withRefreshLock: (fn: () => unknown) => fn(),
    }),
    // pi compares these to notice a sign-in done by another process (`reconnectSignedIn`); answering
    // with the stored tokens keeps that check truthful instead of always "no tokens".
    tokens: (name: string, url: string) => {
      const entry = sh.oauth.get(name);
      return entry && entry.url === url ? (entry.state as { tokens?: unknown } | undefined)?.tokens : undefined;
    },
    remove: (name: string, _url?: string) => {
      const had = sh.oauth.delete(name);
      persist(name, null);
      return had;
    },
  };

  // pi's own MCP extension, fed by us. `registerCommand` is watched to get hold of its `/mcp` handler.
  let mcpCommand: { handler: (args: string, ctx: any) => unknown } | undefined;
  const watched = new Proxy(pi as any, {
    get(target, prop) {
      if (prop === "registerCommand") {
        return (name: string, spec: any) => {
          if (String(name).replace(/^\//, "") === "mcp") mcpCommand = spec;
          return target.registerCommand(name, spec);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  createMcpExtension({ credentials, loadConfig: () => ({ servers: [], errors: [] }) } as any)(watched);

  /** Remembers the OAuth states the shell sent (JSON `{url, state}` per server). */
  function takeOauth(reply: Reply) {
    for (const [name, text] of Object.entries(reply.oauth ?? {})) {
      try {
        const entry = JSON.parse(text) as OauthEntry;
        if (typeof entry?.url === "string") sh.oauth.set(name, entry);
      } catch {
        // A damaged entry only means the user signs in again.
      }
    }
  }

  /** Registers one server, replacing the earlier registration when its config changed. */
  function register(server: ServerReply) {
    if (!server.config) return;
    const text = JSON.stringify(server.config);
    if (registered.get(server.name) === text) return;
    try {
      pi.registerMcpServer(server.name, server.config as any);
      registered.set(server.name, text);
    } catch (e) {
      console.error(`[aion-mcp] cannot register ${server.name}: ${e}`);
    }
  }

  /** Makes the registered servers match the ones the shell says the active agent uses. */
  async function sync(ctx: any) {
    const reply = await ask(ctx, { op: "active", cwd: ctx.cwd, have: [...sh.oauth.keys()] });
    if (!reply.ok) return;
    takeOauth(reply);
    allowed = new Set(reply.allowed ?? []);
    const wanted = new Set<string>();
    for (const server of reply.servers ?? []) {
      known.add(server.name);
      if (server.problem) {
        const key = `${server.name}:${server.problem.code}`;
        if (!reported.has(key)) {
          reported.add(key);
          ctx.ui.notify(`MCP server ${server.plugin}/${server.server} not started: ${server.problem.code}${server.problem.detail ? ` (${server.problem.detail})` : ""}`, "warning");
        }
        continue;
      }
      wanted.add(server.name);
      register(server);
    }
    // Servers of the previous agent (or ones started for a check) that this agent does not use.
    for (const name of [...registered.keys()]) {
      if (wanted.has(name)) continue;
      try {
        pi.unregisterMcpServer(name);
      } catch (e) {
        console.error(`[aion-mcp] cannot unregister ${name}: ${e}`);
      }
      registered.delete(name);
    }
  }

  pi.on("input", async (_event: any, ctx: any) => {
    lastCtx = ctx;
    flushUnsent(ctx);
    try {
      await sync(ctx);
    } catch (e) {
      console.error(`[aion-mcp] sync failed: ${e}`);
    }
    // Never alters the message: only the set of servers changes.
    return undefined;
  });

  // --- tool confirmation ------------------------------------------------------------------------

  /** Splits `mcp__<server>__<tool>`: server names may contain `_`, so the known names are tried longest first. */
  function split(toolName: string): { server: string; tool: string } | undefined {
    if (!toolName.startsWith("mcp__")) return undefined;
    const rest = toolName.slice("mcp__".length);
    const names = [...known, ...registered.keys()].sort((a, b) => b.length - a.length);
    for (const name of names) {
      if (rest.startsWith(`${name}__`)) return { server: name, tool: rest.slice(name.length + 2) };
    }
    const at = rest.indexOf("__");
    return at > 0 ? { server: rest.slice(0, at), tool: rest.slice(at + 2) } : undefined;
  }

  /** Questions are asked one at a time: parallel calls of one message must not stack up dialogs. */
  let queue: Promise<unknown> = Promise.resolve();

  pi.on("tool_call", async (event: any, ctx: any) => {
    const parts = split(String(event.toolName));
    if (!parts) return undefined;
    lastCtx = ctx;
    const hint = (pi.getAllTools() as any[]).find((t) => t.name === event.toolName)?.annotations;
    if (hint?.readOnlyHint === true) return undefined;
    const key = `${parts.server}/${parts.tool}`;
    const run = queue.then(async () => {
      // Re-checked after waiting: an earlier answer may have been "always".
      if (allowed.has(key)) return undefined;
      let args = "";
      try {
        args = JSON.stringify(event.input ?? {});
      } catch {
        args = "";
      }
      if (args.length > ARGS_PREVIEW_CHARS) args = `${args.slice(0, ARGS_PREVIEW_CHARS)}…`;
      let choice: string | undefined;
      try {
        choice = await ctx.ui.select(`Run ${parts.tool} on ${parts.server}?\n${args}`, [ALLOW_ONCE, ALLOW_ALWAYS, DENY]);
      } catch {
        choice = undefined;
      }
      if (choice === ALLOW_ALWAYS) {
        allowed.add(key);
        const saved = await ask(ctx, { op: "allow_tool", name: parts.server, tool: parts.tool });
        if (!saved.ok) ctx.ui.notify(`Could not remember the choice for ${parts.tool}: ${saved.error}`, "warning");
        return undefined;
      }
      if (choice === ALLOW_ONCE) return undefined;
      return { block: true, reason: `The user did not allow ${parts.tool} on ${parts.server}.` };
    });
    queue = run.catch(() => undefined);
    return run;
  });

  // --- /aion-mcp: actions started from the plugins page ------------------------------------------

  /** Wraps `ctx` so pi's `/mcp` handler writes into `lines` and cannot ask the user anything. */
  function captured(ctx: any, lines: string[], waitForCancel: boolean) {
    const ui = new Proxy(ctx.ui, {
      get(target, prop) {
        if (prop === "notify") return (message: string) => void lines.push(String(message));
        if (prop === "input" && waitForCancel) {
          // pi offers "paste the address you were sent to" as a fallback to the loopback callback.
          // Nobody can paste it here, so the dialog stays open until the callback wins (pi aborts
          // it) or the action is cancelled.
          return (_title: string, _placeholder?: string, opts?: { signal?: AbortSignal }) =>
            new Promise<string | undefined>((resolve) => {
              sh.cancelLogin = () => resolve(undefined);
              opts?.signal?.addEventListener("abort", () => resolve(undefined));
            });
        }
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return new Proxy(ctx, {
      get(target, prop) {
        if (prop === "ui") return ui;
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  /** Runs pi's `/mcp <args>` and returns the lines it printed. */
  async function runMcp(ctx: any, args: string, waitForCancel = false): Promise<string[]> {
    const lines: string[] = [];
    if (!mcpCommand) throw new Error("pi's MCP commands are not available");
    await mcpCommand.handler(args, captured(ctx, lines, waitForCancel));
    return lines;
  }

  /** The line of `/mcp` about `name`, classified. */
  async function statusOf(ctx: any, name: string): Promise<{ status: string; line: string }> {
    const lines = await runMcp(ctx, "");
    const line = lines.flatMap((l) => l.split("\n")).find((l) => l.includes(name)) ?? "";
    const text = line.toLowerCase();
    if (/needs sign-in|sign in|login/.test(text)) return { status: "needs_login", line };
    if (/connected/.test(text) && !/disconnected/.test(text)) return { status: "connected", line };
    if (/starting|connecting|pending/.test(text)) return { status: "pending", line };
    return { status: line ? "failed" : "unknown", line };
  }

  /** Waits for a server that is still starting. */
  async function settled(ctx: any, name: string) {
    let now = await statusOf(ctx, name);
    for (let i = 0; i < STATUS_POLLS && now.status === "pending"; i++) {
      await new Promise((r) => setTimeout(r, STATUS_POLL_MS));
      now = await statusOf(ctx, name);
    }
    return now;
  }

  /** Tools of a server as the plugins page shows them. */
  function toolsOf(name: string): ActionResult["tools"] {
    const prefix = `mcp__${name}__`;
    return (pi.getAllTools() as any[])
      .filter((t) => String(t.name).startsWith(prefix))
      .map((t) => ({
        name: String(t.name).slice(prefix.length),
        description: String(t.description ?? ""),
        readOnly: t.annotations?.readOnlyHint === true,
      }));
  }

  /** Runs one action and builds its report. */
  async function perform(ctx: any, action: string, name: string): Promise<ActionResult> {
    const reply = await ask(ctx, { op: "server", name, cwd: ctx.cwd, have: [...sh.oauth.keys()] });
    takeOauth(reply);
    const server = reply.servers?.[0];
    if (!reply.ok || !server) return { ok: false, message: reply.error ?? "server_not_found", status: "failed", tools: [] };
    if (server.problem || !server.config) {
      return { ok: false, message: server.problem?.code ?? "unsupported", status: "failed", tools: [] };
    }
    known.add(server.name);
    register(server);
    let now = await settled(ctx, name);
    if (action === "login" && now.status !== "connected") {
      // What pi printed while signing in ("Signed in, but <why>", "Sign-in failed: ...") is kept: when
      // the server still is not connected it is the only clue to why, so it goes into the message.
      const said = await runMcp(ctx, `login ${name}`, true);
      now = await settled(ctx, name);
      if (now.status !== "connected") {
        const detail = said.filter((l) => !l.startsWith("Sign in to MCP server")).join("\n").trim();
        if (detail) now = { ...now, line: `${detail}\n${now.line}` };
      }
    } else if (action === "logout") {
      await runMcp(ctx, `logout ${name}`);
      now = await settled(ctx, name);
    } else if (action === "reconnect" || (action === "check" && now.status === "failed")) {
      await runMcp(ctx, `reconnect ${name}`);
      now = await settled(ctx, name);
    }
    // Signing out leaves the server waiting for a sign-in: that is success, not a failure.
    const ok = now.status === "connected" || now.status === "needs_login";
    return { ok, message: now.line, status: now.status, tools: now.status === "connected" ? toolsOf(name) : [] };
  }

  pi.registerCommand("aion-mcp", {
    description: "AION Desktop: check, sign in to or sign out of a plugin's MCP server (used by the app)",
    handler: async (args: string, ctx: any) => {
      lastCtx = ctx;
      flushUnsent(ctx);
      const [action, rid, name] = args.trim().split(/\s+/);
      if (action === "cancel") {
        sh.cancelLogin?.();
        return;
      }
      if (!rid || !name || !["check", "login", "logout", "reconnect"].includes(action)) return;
      let result: ActionResult;
      try {
        result = await perform(ctx, action, name);
      } catch (e) {
        result = { ok: false, message: String(e), status: "failed", tools: [] };
      }
      sh.cancelLogin = undefined;
      await ask(ctx, { op: "result", rid, ...result });
    },
  });
}
