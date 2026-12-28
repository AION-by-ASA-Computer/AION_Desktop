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
 * the pi process. The shell also sends, with every `bash` call it allows, the environment of the
 * active chat (its Python `.venv`, its temporary folders: `src-tauri/src/python/session.rs`), added
 * on top of what `bash` inherits. See `docs/piano-sandbox-agente.md`, "2. Ambiente di bash".
 *
 * `bash` also gets a `description` argument: the model says in plain words what the command does, and
 * the approval card shows that sentence first and the command below it. It is only a text for the user:
 * no rule reads it, because the model could be wrong or misled about its own command.
 *
 * And the `sandbox_install` tool: Python packages for this chat only, installed by the shell in the
 * chat's `.venv` once the gate approved the call (`src-tauri/src/python/packages.rs`).
 *
 * And the `apply_file` tool: puts a document the agent generated in its working folder in place of a
 * file of the user, after a backup the user can restore ("Ripristina originale"), atomically and
 * never over a file open in Word or Excel (`src-tauri/src/documents/apply.rs`). See
 * `docs/piano-sandbox-agente.md`, "3. Flusso dei documenti dell'utente".
 *
 * It also lends its channel to `aion-ask`, which must know whether the app is hidden in the tray before
 * asking a question (`PRESENCE_EVENT`): one private channel is enough.
 *
 * Loaded by the shell with `--extension` (`rpc_command` in `src-tauri/src/pi.rs`). pi reloads
 * extensions when the chat changes, so state that must survive a reload lives on `globalThis`.
 */
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { PRESENCE_EVENT, type PresenceEvent } from "./aion-ask-utils.ts";

/** Title prefix of a channel request; the shell matches it together with the nonce. */
const CHANNEL_PREFIX = "aion-permissions:";
/** Environment variable the shell passes the nonce in. */
const NONCE_ENV = "AION_PERMISSIONS_NONCE";
/**
 * Title prefix of the question shown to the user; the rest is the JSON built by the shell (`Details`
 * in `permissions/mod.rs`). The WebView turns it into a card (`ui/src/data/adapters/pi/translate.ts`).
 */
const QUESTION_PREFIX = "aion-permission:";

/** What the model is told about the `description` argument of `bash`. */
const COMMAND_DESCRIPTION =
  "What the command does, for a user who does not know the command line. It completes the sentence " +
  "\"The agent asks permission to: ...\". One short sentence in the language the user writes in, starting with a verb, " +
  "e.g. \"Read the contents of Budget.xlsx\" or \"Delete the 3 temporary files in Reports\". " +
  "Name the files, folders or sites involved and use no command names, flags or jargon. " +
  "Describe every effect of the command: always say when it deletes, overwrites, moves, installs, downloads or sends something.";

/** State shared by every load of this extension in the pi process. */
interface Shared {
  /** The channel nonce, read once from the environment; undefined when pi was not started by the app. */
  nonce?: string;
  /** Upper-case names of the variables `bash` must not inherit; undefined until the shell said them. */
  hide?: Set<string>;
  /** Environment of the active chat's `bash`, from the last `bash` call the shell allowed. */
  env?: ChatEnv;
}

/** Variables the shell adds to `bash` for the active chat (`BashEnv` in `python/session.rs`). */
interface ChatEnv {
  /** Variables to set, overriding the inherited value. */
  set: [string, string][];
  /** Folders to put at the front of `PATH`, in this order. */
  pathPrepend: string[];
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
  /** With an `allow` for `bash`: the chat's environment. */
  env?: ChatEnv;
  /** Answer of `install`: what was installed, for the model. */
  text?: string;
  /** Answer of `apply`: `applied`, or `locked` when the file is open in another program. */
  status?: "applied" | "locked";
  /** `applied`: how the file was written (`path` is the original, or its copy `Name (1).ext`). */
  mode?: "created" | "replaced" | "copy";
  /** `applied`: id of the record behind the download card, when it was recorded. */
  documentId?: string | null;
  backupId?: string | null;
  message?: string;
  /** Answer of `presence`: the app is hidden in the tray. */
  away?: boolean;
}

/**
 * Lines of the `apply_file` result the WebView looks for: the download card and "Ripristina
 * originale" (`ui/src/chat/lib/applied-documents.ts`). Keep the two in step.
 */
const DOCUMENT_LINE = "Document id: ";
const BACKUP_LINE = "Backup id: ";

/**
 * Text of a successful `apply_file` for the model. It says plainly that the work is done: small
 * models told only "Applied to X" read the user's request again as if it were new and made the
 * same document again, then numbered copies of it (seen with a 3B-active model).
 */
function appliedText(reply: Reply): string {
  const lines =
    reply.mode === "copy"
      ? [`Saved as a copy: ${reply.path}. The original was left unchanged.`]
      : reply.mode === "created"
        ? [`Created ${reply.path} (it did not exist before).`]
        : [`Replaced ${reply.path}. The original was saved and the user can restore it.`];
  lines.push(
    "This file is done: do not generate or apply it again. Tell the user in your final answer and stop, unless their request asks for more.",
  );
  if (reply.documentId) lines.push(DOCUMENT_LINE + reply.documentId);
  if (reply.backupId) lines.push(BACKUP_LINE + reply.backupId);
  return lines.join("\n");
}

/**
 * Applies the chat's variables to `env` (already without the hidden ones). Names are compared without
 * case because Windows environments are case-insensitive (`Path` and `PATH` are the same variable):
 * keeping both spellings would leave the child with two competing values.
 */
function applyChatEnv(env: Record<string, string | undefined>, chat: ChatEnv | undefined) {
  if (!chat) return env;
  const keyOf = (name: string) => Object.keys(env).find((k) => k.toUpperCase() === name.toUpperCase());
  for (const [name, value] of chat.set) {
    const old = keyOf(name);
    if (old !== undefined) delete env[old];
    env[name] = value;
  }
  if (chat.pathPrepend.length > 0) {
    const key = keyOf("PATH") ?? "PATH";
    const sep = process.platform === "win32" ? ";" : ":";
    env[key] = [...chat.pathPrepend, env[key]].filter((p) => p).join(sep);
  }
  return env;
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

  // The promise is set synchronously: `aion-ask` reads it as soon as the event has been emitted.
  pi.events.on(PRESENCE_EVENT, (data) => {
    const event = data as PresenceEvent;
    event.away = ask(event.ctx, { op: "presence" }).then((reply) => reply.away === true);
  });

  // --- bash without the keys ----------------------------------------------------------------------

  const bash = createBashToolDefinition(process.cwd(), {
    spawnHook: ({ command, cwd, env }: any) => {
      const clean: Record<string, string | undefined> = {};
      for (const [name, value] of Object.entries(env as Record<string, string | undefined>)) {
        const upper = name.toUpperCase();
        if (upper.startsWith("AION_") || sh.hide?.has(upper)) continue;
        clean[name] = value;
      }
      return { command, cwd, env: applyChatEnv(clean, sh.env) };
    },
  } as any) as any;
  // pi's own arguments stay as they are. `description` comes after `command`, so the model describes
  // the command it has just written.
  const { command, ...otherArguments } = bash.parameters.properties;
  pi.registerTool({
    ...bash,
    parameters: Type.Object({
      command,
      description: Type.String({ description: COMMAND_DESCRIPTION }),
      ...otherArguments,
    }),
    // Required, so that models write it, but never a reason to fail a command: small models, scripts of
    // `codemode` and chats saved by earlier versions may leave it out. The card then shows the command alone.
    prepareArguments: (args: any) =>
      args && typeof args === "object" && typeof args.description !== "string" ? { ...args, description: "" } : args,
  } as any);

  // --- Python packages for the chat ---------------------------------------------------------------

  pi.registerTool({
    name: "sandbox_install",
    label: "Install Python packages",
    description:
      "Install Python packages from PyPI into this chat's own Python environment (wheels only). " +
      "The base set is already installed and must not be installed again: openpyxl, python-docx, python-pptx, " +
      "pypdfium2, markitdown, Pillow, matplotlib, pandas (and numpy). The user may be asked to approve.",
    promptSnippet: "Install extra Python packages for this chat's scripts",
    promptGuidelines: [
      "Run Python scripts with `python` from bash; write them, and the files they produce, in the working folder.",
      "Your scripts already import openpyxl, python-docx, python-pptx, pypdfium2, markitdown, Pillow, matplotlib and pandas: never install those.",
      "For any other package use sandbox_install, never `pip install` (it is disabled) and never the system Python.",
      "Write paths for Python in the form C:/Users/... (forward slashes).",
    ],
    parameters: Type.Object({
      packages: Type.Array(Type.String({ description: "A PyPI requirement, e.g. `seaborn` or `reportlab>=4`" }), {
        description: "Packages to install",
        minItems: 1,
        maxItems: 20,
      }),
    }),
    // Installations of one message would race on the same environment.
    executionMode: "sequential",
    async execute(_toolCallId: string, params: { packages: string[] }, _signal: any, _onUpdate: any, ctx: any) {
      // Runs only after the gate allowed this exact list (`tool_call` below): the shell checks it again.
      const reply = await ask(ctx, { op: "install", packages: params.packages, cwd: ctx.cwd });
      return { content: [{ type: "text", text: reply.text ?? "Installed." }], details: undefined };
    },
  } as any);

  // --- documents of the user ---------------------------------------------------------------------

  pi.registerTool({
    name: "apply_file",
    label: "Apply a document",
    description:
      "Put a file you generated in your working folder in place of a file of the user (Word, Excel, PowerPoint, " +
      "CSV, PDF...). The original is saved first and the user can restore it; the replacement is atomic and is " +
      "refused if the original changed after you read it or is open in another program. The user may be asked " +
      "to approve, and may choose to save your file as a copy next to the original instead.",
    promptSnippet: "Replace a document of the user with one you generated, reversibly",
    promptGuidelines: [
      "Never write a document of the user directly (no `write`, `edit` or script saving over it): generate the result in the working folder, then call apply_file.",
      "Before apply_file, check the generated file (open it again with its library) and give a short summary of what changed.",
      "If apply_file says the original changed, read it again and regenerate the file; if it says the file is open, tell the user.",
      "A new document: first check whether the destination already exists (ask before replacing it). Once apply_file succeeded the document is done: never create it again or a numbered copy, unless the user asks.",
    ],
    parameters: Type.Object({
      source: Type.String({ description: "The generated file, in your working folder" }),
      destination: Type.String({ description: "The user's file to replace (it may not exist yet)" }),
      summary: Type.String({ description: "What changed, in one or two sentences for the user" }),
    }),
    // Two replacements of one message could touch the same file.
    executionMode: "sequential",
    async execute(
      _toolCallId: string,
      params: { source: string; destination: string; summary: string },
      _signal: any,
      _onUpdate: any,
      ctx: any,
    ) {
      // Runs only after the gate allowed this exact call (`tool_call` below): the shell checks it again.
      const request = { op: "apply", ...params, cwd: ctx.cwd, copy: false };
      let reply = await ask(ctx, request);
      // The file is open in Word or Excel: the user closes it and retries, or keeps a copy instead.
      while (reply.status === "locked" && reply.details) {
        const choice = await ctx.ui.select(QUESTION_PREFIX + JSON.stringify(reply.details), reply.details.options, {
          signal: ctx.signal,
        });
        if (choice !== "retry" && choice !== "copy") {
          throw new Error(`${reply.message ?? "the file is open in another program"}; the user did not retry`);
        }
        reply = await ask(ctx, { ...request, copy: choice === "copy" });
      }
      return { content: [{ type: "text", text: appliedText(reply) }], details: undefined };
    },
  } as any);

  // --- the gate -----------------------------------------------------------------------------------

  /** Questions are shown one at a time: parallel calls of one message must not stack up cards. */
  let queue: Promise<unknown> = Promise.resolve();

  /** Applies a decision that needs no question. `undefined` lets pi run the tool. */
  function settle(event: any, reply: Reply): { block: true; reason: string } | undefined {
    if (reply.decision === "allow") {
      // The next command runs in the environment of the chat it was allowed for (none: inherited only).
      if (event.toolName === "bash") sh.env = reply.env;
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
