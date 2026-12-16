import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type { CoreHttpClient } from "../api/http-client.js";
import { asRecord } from "../api/models/parse-helpers.js";
import type { CommandOutput } from "../cli/commands/command-helpers.js";
import { redactSensitive } from "../error-redaction.js";
import { ACP_PERMISSION_DENIED, type AcpSession } from "./acp-client.js";

const BASE = "/v1/coworkers/me/chat-runtime";
const POLL_MS = 2_000;
const MAX_BACKOFF_MS = 30_000;
/** Local authority ends this long before the lease Core acknowledged. */
const LEASE_MARGIN_MS = 5_000;

export interface ChatRuntimeOptions {
  client: CoreHttpClient;
  prepareTurn: (signal: AbortSignal) => {
    openSession(): Promise<AcpSession>;
    secrets: string[];
    close(): void;
  };
  stdout: CommandOutput;
  signal: AbortSignal;
  once: boolean;
  /** The runtime key and `--agent-env` values: never posted to the Room. */
  secrets: string[];
  /** Injected in tests. */
  now?: () => number;
  pollMs?: number;
}

interface HttpFailure {
  status?: number;
}

function status(error: unknown): number | undefined {
  return (error as HttpFailure | undefined)?.status;
}

/**
 * Core refused the key, its Room or its Network, or answered with a redirect
 * the client refuses to follow: no retry can help.
 */
function isFatal(error: unknown): boolean {
  const code = status(error);
  return (
    code === 401 ||
    code === 403 ||
    (code === undefined &&
      error instanceof Error &&
      /redirect/iu.test(error.message))
  );
}

interface ClaimedTurn {
  mentionId: string;
  fence: number;
  leaseMs: number;
}

function readTurn(response: unknown): ClaimedTurn | null {
  const turn = asRecord(asRecord(asRecord(response).data).turn);
  return typeof turn.mentionId === "string" &&
    typeof turn.fence === "number" &&
    typeof turn.leaseMs === "number"
    ? { mentionId: turn.mentionId, fence: turn.fence, leaseMs: turn.leaseMs }
    : null;
}

/**
 * Answers one claimed turn. The prompt goes to the agent only after Core's
 * first start grant, and only while the last lease Core acknowledged is live
 * by the local monotonic clock. A failed, refused or unanswered start never
 * becomes a second start: the turn is dropped and Core settles it.
 */
async function runTurn(
  options: ChatRuntimeOptions,
  runnerId: string,
  turn: ClaimedTurn,
): Promise<string> {
  const now = options.now ?? (() => performance.now());
  const claim = { fence: turn.fence, runnerId };
  const path = `${BASE}/turns/${encodeURIComponent(turn.mentionId)}`;
  let deadline = now() + turn.leaseMs - LEASE_MARGIN_MS;
  let lastAcknowledgedAt = -Infinity;
  const stop = new AbortController();
  const signal = AbortSignal.any([options.signal, stop.signal]);

  const armDeadline = () =>
    setTimeout(() => stop.abort(), Math.max(0, deadline - now()));
  let deadlineTimer = armDeadline();
  function acknowledge(sentAt: number, leaseMs: number): void {
    if (signal.aborted || sentAt < lastAcknowledgedAt) return;
    if (now() >= deadline) {
      stop.abort();
      return;
    }
    lastAcknowledgedAt = sentAt;
    deadline = sentAt + leaseMs - LEASE_MARGIN_MS;
    clearTimeout(deadlineTimer);
    if (now() >= deadline) stop.abort();
    else deadlineTimer = armDeadline();
  }

  const renewEvery = Math.max(1_000, Math.floor(turn.leaseMs / 3));
  const renewer = setInterval(() => {
    if (now() >= deadline) {
      stop.abort();
      return;
    }
    const sentAt = now();
    options.client
      .post(`${path}/renew`, claim, signal)
      .then((response) => {
        const leaseMs = asRecord(asRecord(response).data).leaseMs;
        if (typeof leaseMs === "number") {
          acknowledge(sentAt, leaseMs);
        }
      })
      .catch((error: unknown) => {
        if (status(error) === 409 || isFatal(error)) stop.abort();
      });
  }, renewEvery);

  let session: AcpSession | undefined;
  let prepared: ReturnType<ChatRuntimeOptions["prepareTurn"]> | undefined;
  try {
    prepared = options.prepareTurn(signal);
    session = await prepared.openSession();
    if (signal.aborted || now() >= deadline) return "lease lost before start";
    const startSentAt = now();
    let prompt: string;
    try {
      const started = asRecord(
        asRecord(await options.client.post(`${path}/start`, claim, signal))
          .data,
      );
      if (typeof started.prompt !== "string") return "start refused";
      prompt = started.prompt;
      if (typeof started.leaseMs === "number") {
        acknowledge(startSentAt, started.leaseMs);
      }
    } catch (error) {
      if (isFatal(error)) throw error;
      return "start refused";
    }
    if (signal.aborted || now() >= deadline) return "lease lost after start";

    let outcome: { text: string } | { error: string };
    try {
      const text = String(
        redactSensitive(await session.prompt(prompt, signal), [
          ...options.secrets,
          ...prepared.secrets,
        ]),
      );
      outcome = text ? { text } : { error: "The agent returned no answer" };
    } catch (error) {
      if (signal.aborted) return "stopped";
      outcome = {
        error:
          error instanceof Error && error.message === ACP_PERMISSION_DENIED
            ? ACP_PERMISSION_DENIED
            : "The agent failed before it answered",
      };
    }
    if (signal.aborted || now() >= deadline) return "lease lost while running";
    // Core acknowledges a repeated identical finish, so a lost answer is retried.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await options.client.post(
          `${path}/finish`,
          { ...claim, ...outcome },
          options.signal,
        );
        return "text" in outcome ? "answered" : "failed";
      } catch (error) {
        const code = status(error);
        if (code === 409) return "turn no longer active";
        if (isFatal(error)) throw error;
        if ((code !== undefined && code < 500) || attempt >= 2) {
          return "finish failed";
        }
        await sleep(1_000, undefined, { signal: options.signal });
      }
    }
  } finally {
    clearInterval(renewer);
    clearTimeout(deadlineTimer);
    stop.abort();
    try {
      await session?.close();
    } finally {
      prepared?.close();
    }
  }
}

/**
 * `sokosumi runtime serve`: polls Core for this key's turns and answers them
 * one at a time through the local ACP agent. Stops on a refused key, Room or
 * Network, on a signal, or after one turn with `once`.
 */
export async function serveChatRuntime(
  options: ChatRuntimeOptions,
): Promise<void> {
  const runnerId = `run_${randomBytes(12).toString("base64url")}`;
  const pollMs = options.pollMs ?? POLL_MS;
  let backoffMs = 0;
  options.stdout.write(`Serving chat turns as runner ${runnerId}.\n`);
  while (!options.signal.aborted) {
    let turn: ClaimedTurn | null;
    try {
      turn = readTurn(
        await options.client.post(
          `${BASE}/claim`,
          { runnerId },
          options.signal,
        ),
      );
      backoffMs = 0;
    } catch (error) {
      if (options.signal.aborted) return;
      if (isFatal(error)) throw error;
      backoffMs = Math.min(MAX_BACKOFF_MS, Math.max(1_000, backoffMs * 2));
      options.stdout.write(
        `Core is unreachable; retrying in ${backoffMs / 1000}s.\n`,
      );
      await sleep(backoffMs, undefined, { signal: options.signal }).catch(
        () => undefined,
      );
      continue;
    }
    if (!turn) {
      await sleep(pollMs, undefined, { signal: options.signal }).catch(
        () => undefined,
      );
      continue;
    }
    options.stdout.write(`Turn ${turn.mentionId}: claimed.\n`);
    let result: string;
    try {
      result = await runTurn(options, runnerId, turn);
    } catch (error) {
      if (options.signal.aborted) return;
      if (isFatal(error)) throw error;
      // One turn failing (the agent did not start, Core hiccuped) keeps serve polling.
      result = "failed locally";
    }
    options.stdout.write(`Turn ${turn.mentionId}: ${result}.\n`);
    if (options.once) return;
  }
}
