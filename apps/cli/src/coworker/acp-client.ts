import { type ChildProcess, spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** The ACP major version this client speaks (`initialize.protocolVersion`). */
export const ACP_PROTOCOL_VERSION = 1;

/** The prompt ended after the client denied the agent a command, file or network action. */
export const ACP_PERMISSION_DENIED =
  "The agent asked to run a command or change files, which is off for this Coworker";

/** One chat reply's worth; Core refuses a longer answer. */
export const MAX_ACP_ANSWER_CHARS = 32_000;

const SETUP_TIMEOUT_MS = 120_000;
/** How long a cancelled agent may take to stop before its process tree is killed. */
const CANCEL_GRACE_MS = 5_000;

/**
 * Splits the owner's `--acp` command into an executable and its arguments,
 * with single and double quotes and backslash escapes. No shell runs it, so
 * no variable, glob or operator is expanded.
 */
export function splitAgentCommand(command: string): string[] {
  const words: string[] = [];
  let word = "";
  let quote: "'" | '"' | null = null;
  let started = false;
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      else word += char;
    } else if (char === "\\" && index + 1 < command.length && quote !== null) {
      index += 1;
      word += command[index];
    } else if (char === "\\" && index + 1 < command.length) {
      index += 1;
      word += command[index];
      started = true;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
      started = true;
    } else if (/\s/u.test(char)) {
      if (started) words.push(word);
      word = "";
      started = false;
    } else {
      word += char;
      started = true;
    }
  }
  if (quote) throw new Error("--acp has an unclosed quote");
  if (started) words.push(word);
  if (words.length === 0) throw new Error("--acp needs an agent command");
  return words;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code?: number; message?: string };
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The option that refuses a permission request, or undefined when the agent
 * offers none. Every request is refused: shell, network and file writes stay
 * off, and nothing from chat can approve one.
 */
function rejectOption(params: unknown): string | undefined {
  const options = record(params).options;
  if (!Array.isArray(options)) return undefined;
  for (const kind of ["reject_once", "reject_always"]) {
    const found = options.find((option) => record(option).kind === kind);
    const optionId = record(found).optionId;
    if (typeof optionId === "string") return optionId;
  }
  return undefined;
}

export interface AcpSession {
  /** Sends the one `session/prompt` and returns the agent's text answer. */
  prompt(text: string, signal: AbortSignal): Promise<string>;
  /** Stops the agent: `session/cancel`, then its process tree after a grace period. */
  close(): Promise<void>;
}

export interface OpenAcpSessionOptions {
  command: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  /** `_meta` for `session/new`: an adapter's own session options. */
  sessionMeta?: Record<string, unknown>;
  spawnImpl?: typeof spawn;
}

function killTree(child: ChildProcess): void {
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, "SIGKILL");
    } else {
      child.kill("SIGKILL");
    }
  } catch {
    // Already gone.
  }
}

/**
 * Starts the agent, negotiates ACP v1 and opens one fresh session in `cwd`.
 * The client offers no file system, terminal or MCP capability. Only text
 * answer chunks are kept; thoughts, tool calls and plans are dropped, and
 * the agent's stderr is discarded unread.
 */
export async function openAcpSession(
  options: OpenAcpSessionOptions,
): Promise<AcpSession> {
  const [executable, ...args] = options.command;
  const child = (options.spawnImpl ?? spawn)(executable, args, {
    shell: false,
    stdio: ["pipe", "pipe", "pipe"],
    cwd: options.cwd,
    env: options.env,
    detached: process.platform !== "win32",
    windowsHide: true,
  });
  child.stderr?.resume();

  let nextId = 0;
  let exited: Error | undefined;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let answer = "";
  let promptActive = false;
  let denied = false;
  let sessionId: string | undefined;

  const send = (message: JsonRpcMessage) => {
    if (exited || !child.stdin?.writable) return;
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  };
  const fail = (error: Error) => {
    exited ??= error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  };
  child.once("error", () =>
    fail(new Error("The agent command could not start")),
  );
  child.once("exit", () => {
    // The ACP process can exit on EOF while its children are still running.
    killTree(child);
    fail(new Error("The agent process exited"));
  });
  child.stdin?.on("error", () => undefined);

  const request = (
    method: string,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> => {
    if (exited) return Promise.reject(exited);
    const id = (nextId += 1);
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        pending.delete(id);
        reject(new Error("The agent request was aborted"));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(value);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", onAbort);
          reject(error);
        },
      });
      send({ id, method, params });
    });
  };

  const handleRequest = (message: JsonRpcMessage) => {
    if (message.method === "session/request_permission") {
      const optionId = promptActive ? rejectOption(message.params) : undefined;
      denied = true;
      send({
        id: message.id,
        result: {
          outcome: optionId
            ? { outcome: "selected", optionId }
            : { outcome: "cancelled" },
        },
      });
      return;
    }
    // No fs, terminal or other client method is offered.
    send({
      id: message.id,
      error: { code: -32601, message: "Method not found" },
    });
  };

  let messageId: unknown;
  const handleUpdate = (params: unknown) => {
    const update = record(record(params).update);
    if (!promptActive || update.sessionUpdate !== "agent_message_chunk") return;
    const content = record(update.content);
    if (content.type !== "text" || typeof content.text !== "string") return;
    // Codex sends a sentence before a tool call and the answer after it as separate messages.
    const separator =
      answer && update.messageId !== undefined && update.messageId !== messageId
        ? "\n\n"
        : "";
    messageId = update.messageId;
    if (answer.length < MAX_ACP_ANSWER_CHARS) {
      answer = (answer + separator + content.text).slice(
        0,
        MAX_ACP_ANSWER_CHARS,
      );
    }
  };

  createInterface({ input: child.stdout! }).on("line", (line) => {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }
    if (message.method && message.id !== undefined && message.id !== null) {
      handleRequest(message);
    } else if (message.method === "session/update") {
      handleUpdate(message.params);
    } else if (typeof message.id === "number") {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) {
        waiter.reject(new Error("The agent answered with an error"));
      } else {
        waiter.resolve(message.result);
      }
    }
  });

  const close = async () => {
    if (exited) return;
    if (sessionId) send({ method: "session/cancel", params: { sessionId } });
    child.stdin?.end();
    const stopped = new Promise((resolve) => child.once("exit", resolve));
    const timer = setTimeout(() => killTree(child), CANCEL_GRACE_MS);
    await stopped;
    clearTimeout(timer);
  };

  const setup = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(SETUP_TIMEOUT_MS),
  ]);
  try {
    const initialized = record(
      await request(
        "initialize",
        {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
          },
        },
        setup,
      ),
    );
    if (initialized.protocolVersion !== ACP_PROTOCOL_VERSION) {
      throw new Error(
        `The agent speaks ACP ${String(initialized.protocolVersion)}, not ${ACP_PROTOCOL_VERSION}`,
      );
    }
    const opened = record(
      await request(
        "session/new",
        {
          cwd: options.cwd,
          mcpServers: [],
          ...(options.sessionMeta && { _meta: options.sessionMeta }),
        },
        setup,
      ),
    );
    if (typeof opened.sessionId !== "string") {
      throw new Error("The agent opened no session");
    }
    sessionId = opened.sessionId;
  } catch (error) {
    killTree(child);
    throw error;
  }

  return {
    async prompt(text, signal) {
      answer = "";
      messageId = undefined;
      denied = false;
      promptActive = true;
      const onAbort = () =>
        send({ method: "session/cancel", params: { sessionId } });
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const result = record(
          await request(
            "session/prompt",
            { sessionId, prompt: [{ type: "text", text }] },
            signal,
          ),
        );
        if (result.stopReason !== "end_turn") {
          // Codex's only reject option ends the turn, so a denial reads as cancelled.
          throw new Error(
            denied
              ? ACP_PERMISSION_DENIED
              : `The agent stopped: ${String(result.stopReason)}`,
          );
        }
        return answer.trim();
      } finally {
        promptActive = false;
        signal.removeEventListener("abort", onAbort);
      }
    },
    close,
  };
}
