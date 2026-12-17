/**
 * aion-permissions: asks the app before every tool call, and the user when the app says so.
 *
 * Role: pi has no permission system; every tool runs with the user's rights. This extension is the
 * hook (`tool_call`) through which AION Desktop decides, per chat, what may run: see
 * `docs/architettura.md`, «Permessi dell'agente».
 *
 * It holds NO rule. `src-tauri/src/permissions/` decides and remembers; here a call is described to
 * the shell, its question is shown, and the user's answer is sent back. Keeping the rules out of pi
 * means one tested implementation, and nothing for the agent to tamper with: the shell builds a grant
 * from the request it kept, so an answer sent from here can only be "yes" or "no" to that request.
 *
 * Private channel: like `aion-mcp`, a request is `ctx.ui.input("aion-permissions:<nonce>", <JSON>)`,
 * which the shell answers itself (`permissions/gate.rs`) and the WebView never sees. The nonce comes
 * in the environment and is removed from it as soon as it is read.
 *
 * Failure policy, the opposite of the other extensions: FAIL CLOSED. No answer, an answer that cannot
 * be read, a dismissed card or an exception all block the call.
 *
 * Also here: `bash` is replaced by pi's own implementation with the provider keys and the app's
 * variables taken out of its environment, in every mode. It prevents accidental leaks (`env`, a
 * script that logs its environment), not a deliberate attack: an approved command can still inspect
 * the pi process.
 *
 * Loaded by the shell with `--extension` (`rpc_command` in `src-tauri/src/pi.rs`). pi reloads
 * extensions when the chat changes, so state that must survive a reload lives on `globalThis`.
 */
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Title prefix of a channel request; the shell matches it together with the nonce. */
const CHANNEL_PREFIX = "aion-permissions:";
/** Environment variable the shell passes the nonce in. */
const NONCE_ENV = "AION_PERMISSIONS_NONCE";
/**
 * Title prefix of the question shown to the user; the rest is the JSON built by the shell (`Details`
 * in `permissions/mod.rs`). The WebView turns it into a card (`ui/src/data/adapters/pi/translate.ts`).
 */
const QUESTION_PREFIX = "aion-permission:";

/** State shared by every load of this extension in the pi process. */
interface Shared {
  /** The channel nonce, read once from the environment; undefined when pi was not started by the app. */
  nonce?: string;
  /** Upper-case names of the variables `bash` must not inherit; undefined until the shell said them. */
  hide?: Set<string>;
}

const g = globalThis as unknown as { __aionPermissions?: Shared };

function shared(): Shared {
  if (!g.__aionPermissions) {
    g.__aionPermissions = { nonce: process.env[NONCE_ENV] || undefined };
    delete process.env[NONCE_ENV];
  }
  return g.__aionPermissions;
}

/** Answer of the shell (`Gate::handle` in `permissions/gate.rs`). */
interface Reply {
  ok: boolean;
  error?: string;
  hide?: string[];
  decision?: "allow" | "ask" | "deny";
  /** Path to open instead of the one the model wrote. */
  path?: string | null;
  reason?: string;
  askId?: string;
  details?: { options: string[] } & Record<string, unknown>;
}

export default function aionPermissions(pi: ExtensionAPI) {
  const sh = shared();

  /** Sends one request on the private channel. Throws when there is no usable answer. */
  async function ask(ctx: any, request: Record<string, unknown>): Promise<Reply> {
    if (!sh.nonce) throw new Error("pi was not started by the app");
    const raw: string | undefined = await ctx.ui.input(CHANNEL_PREFIX + sh.nonce, JSON.stringify(request));
    const reply = raw ? (JSON.parse(raw) as Reply) : undefined;
    if (!reply?.ok) throw new Error(reply?.error ?? "no answer from the app");
    return reply;
  }

  /** Tells the shell the gate is in place (a prompt waits for it) and learns what to hide from `bash`. */
  async function hello(ctx: any) {
    const reply = await ask(ctx, { op: "hello" });
    sh.hide = new Set((reply.hide ?? []).map((name) => name.toUpperCase()));
  }

  // Not awaited on purpose: at startup pi reads its stdin only after every `session_start` handler has
  // returned, so waiting here for the shell's answer would never end (pi would even exit, having
  // nothing left to do). `judge` says hello again if a tool is called before the answer arrives.
  pi.on("session_start", (_event: any, ctx: any) => {
    hello(ctx).catch((e) => {
      // The prompt will fail visibly in the app (`profile_activate`), and every call is blocked here.
      console.error(`[aion-permissions] not ready: ${e}`);
    });
  });

  // --- bash without the keys ----------------------------------------------------------------------

  pi.registerTool(
    createBashToolDefinition(process.cwd(), {
      spawnHook: ({ command, cwd, env }: any) => {
        const clean: Record<string, string | undefined> = {};
        for (const [name, value] of Object.entries(env as Record<string, string | undefined>)) {
          const upper = name.toUpperCase();
          if (upper.startsWith("AION_") || sh.hide?.has(upper)) continue;
          clean[name] = value;
        }
        return { command, cwd, env: clean };
      },
    } as any) as any,
  );

  // --- the gate -----------------------------------------------------------------------------------

  /** Questions are shown one at a time: parallel calls of one message must not stack up cards. */
  let queue: Promise<unknown> = Promise.resolve();

  /** Applies a decision that needs no question. `undefined` lets pi run the tool. */
  function settle(event: any, reply: Reply): { block: true; reason: string } | undefined {
    if (reply.decision === "allow") {
      // pi opens exactly the file that was judged, not the name the model used for it.
      if (typeof reply.path === "string") event.input.path = reply.path;
      return undefined;
    }
    return { block: true, reason: `Not allowed: ${reply.reason ?? "no permission"}.` };
  }

  async function judge(event: any, ctx: any) {
    if (!sh.hide) await hello(ctx);
    const tool = String(event.toolName);
    const hint = (pi.getAllTools() as any[]).find((t) => t.name === tool)?.annotations;
    const request = {
      op: "authorize",
      tool,
      input: event.input ?? {},
      readOnly: hint?.readOnlyHint === true,
      cwd: ctx.cwd,
    };
    const first = await ask(ctx, request);
    if (first.decision !== "ask") return settle(event, first);

    const turn = queue.then(async () => {
      // Asked again after waiting: the previous answer may have enabled this call too.
      const now = await ask(ctx, { ...request, show: true });
      if (now.decision !== "ask") return settle(event, now);
      if (!now.details || !now.askId) throw new Error("incomplete question");
      // The signal closes the question when the user stops the answer, which frees the queue.
      const choice = await ctx.ui.select(QUESTION_PREFIX + JSON.stringify(now.details), now.details.options, {
        signal: ctx.signal,
      });
      return settle(event, await ask(ctx, { op: "answer", askId: now.askId, choice: choice ?? "deny" }));
    });
    queue = turn.catch(() => undefined);
    return turn;
  }

  pi.on("tool_call", async (event: any, ctx: any) => {
    try {
      return await judge(event, ctx);
    } catch (e) {
      return { block: true, reason: `Not allowed: the permission check failed (${e}).` };
    }
  });

  // pi saves long outputs in the temporary folder and tells the model to read them there: the shell
  // lets this chat read exactly those files.
  pi.on("tool_result", async (event: any, ctx: any) => {
    const path = event.details?.fullOutputPath;
    if (typeof path !== "string") return undefined;
    try {
      await ask(ctx, { op: "output", path });
    } catch {
      // Reading the file will simply ask the user.
    }
    return undefined;
  });
}
