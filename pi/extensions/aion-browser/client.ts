/**
 * Client of the shell's browser bridge (src-tauri/src/browser/bridge.rs), used by the tools of
 * the `aion-browser` extension (index.ts).
 *
 * The shell owns the browser; this client only forwards one tool call at a time over the local
 * endpoint (a Windows named pipe, or a Unix socket on macOS/Linux) whose path and token pi
 * receives from the shell as environment variables. Protocol: one JSON object per line,
 * `{id, token, method, params}` -> `{id, ok, result | error}`.
 *
 * One connection per call: no socket stays open between tool calls, as pi's extension docs ask
 * ("Long-lived resources and shutdown"), and a broken connection never poisons the next call.
 *
 * Security: the endpoint and token are read once, when pi loads the extension, and then removed
 * from pi's environment. Commands the model runs with pi's `bash` tool inherit that environment;
 * without this, a script could read the token and drive the browser directly, skipping the shell's
 * checks and the user's confirmations (docs/piano-browser-integrato.md, 1.7).
 *
 * pi loads this module again for every new or switched session (it reloads extensions), and by
 * then the variables are gone; the captured values are therefore kept on `globalThis` under a
 * private symbol, which lives in pi's process memory and is never passed to child processes.
 */
import { connect, type Socket } from "node:net";

/** Environment variables set by the shell (`bridge.rs`, `ENV_ENDPOINT` / `ENV_TOKEN`). */
const ENV_ENDPOINT = "AION_BROWSER_IPC";
const ENV_TOKEN = "AION_BROWSER_TOKEN";

/**
 * Upper bound for one call. A navigation waits up to 30 s for the page load in the shell, and the
 * first call of a session may also launch the browser (up to 20 s): 90 s covers both.
 */
const CALL_TIMEOUT_MS = 90_000;

/**
 * Connection attempts when the pipe is momentarily busy: the shell creates a new pipe instance
 * right after each client connects, so a second client arriving in that instant retries.
 */
const CONNECT_ATTEMPTS = 5;
const CONNECT_RETRY_MS = 100;

/** Endpoint and token of the bridge. */
interface BridgeAccess {
  endpoint?: string;
  token?: string;
}

/** Where the captured access survives extension reloads within this pi process (module docs). */
const ACCESS_KEY = Symbol.for("aion-desktop.browser-bridge");
const store = globalThis as { [ACCESS_KEY]?: BridgeAccess };

/**
 * Endpoint and token: taken from the environment the first time the module loads, then removed
 * from it; later loads (session switches) reuse the captured values.
 */
const bridge: BridgeAccess = (store[ACCESS_KEY] ??= {
  endpoint: process.env[ENV_ENDPOINT],
  token: process.env[ENV_TOKEN],
});
delete process.env[ENV_ENDPOINT];
delete process.env[ENV_TOKEN];

/** Whether the shell gave this pi process access to the browser. */
export function bridgeAvailable(): boolean {
  return Boolean(bridge.endpoint && bridge.token);
}

/**
 * Calls one bridge method and returns its result. Throws an Error whose message is meant for the
 * model (pi turns a thrown error into a failed tool result): bridge errors are passed through.
 *
 * @param method  `navigate`, `read`, `snapshot` or `tabs`
 * @param params  method parameters, as documented in bridge.rs
 * @param signal  pi's abort signal: aborting closes the connection (the shell finishes the
 *                current browser step on its own, the result is dropped)
 */
export async function callBridge(
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const { endpoint, token } = bridge;
  if (!endpoint || !token) {
    throw new Error("The browser is not available in this session (no connection to AION Desktop).");
  }
  const socket = await connectWithRetry(endpoint, signal);
  return await new Promise((resolve, reject) => {
    let buffer = "";
    const finish = (error: Error | null, value?: Record<string, unknown>) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      if (error) reject(error);
      else resolve(value ?? {});
    };
    const onAbort = () => finish(new Error("Cancelled"));
    const timer = setTimeout(
      () => finish(new Error(`The browser did not answer within ${CALL_TIMEOUT_MS / 1000} s.`)),
      CALL_TIMEOUT_MS,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      let answer: { ok?: boolean; result?: Record<string, unknown>; error?: string };
      try {
        answer = JSON.parse(buffer.slice(0, newline));
      } catch {
        finish(new Error("Unreadable answer from the browser."));
        return;
      }
      if (answer.ok) finish(null, answer.result ?? {});
      else finish(new Error(answer.error ?? "The browser reported an error."));
    });
    socket.on("error", (e) => finish(new Error(`Connection to the browser failed: ${e.message}`)));
    socket.on("close", () => finish(new Error("The browser closed the connection.")));
    socket.write(`${JSON.stringify({ id: 1, token, method, params })}\n`);
  });
}

/** Connects to the endpoint, retrying while the pipe is busy or not yet re-created. */
async function connectWithRetry(endpoint: string, signal?: AbortSignal): Promise<Socket> {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < CONNECT_ATTEMPTS; attempt++) {
    if (signal?.aborted) throw new Error("Cancelled");
    try {
      return await new Promise<Socket>((resolve, reject) => {
        const socket = connect(endpoint);
        socket.once("connect", () => resolve(socket));
        socket.once("error", reject);
      });
    } catch (e) {
      lastError = e as Error;
      await new Promise((r) => setTimeout(r, CONNECT_RETRY_MS));
    }
  }
  throw new Error(`Cannot reach the browser of AION Desktop: ${lastError?.message ?? "unknown error"}`);
}
