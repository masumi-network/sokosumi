import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  type IndexedRuntimeEvent,
  type RuntimeCancelInput,
  type RuntimeEventStreamInput,
  type RuntimeHealth,
  type RuntimeInspectInput,
  type RuntimeResetInput,
  type RuntimeTurnInput,
  type RuntimeTurnRef,
  SOKO_BOT_TURN_TOKEN_HEADER,
  type SokoBotRuntime,
} from "@sokosumi/soko-bot";
import { waitUntil } from "@vercel/functions";
import { Drive, type NetworkPolicy, Sandbox } from "@vercel/sandbox";
import { getBetterAuthPublicBaseUrl, getEnv } from "@/config/env";
import { isGuestTurn } from "@/helpers/soko-bot-owner";
import { databaseNow } from "@/lib/db/database-now";
import prisma from "@/lib/db/prisma";
import {
  emitCoreError,
  recordCoreWarning,
  runAsBackgroundWork,
} from "@/lib/evlog";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  cancelStoredTurn,
  InProcessSokoBotRuntime,
  inspectStoredSession,
  resetStoredSession,
  streamStoredEvents,
} from "@/lib/soko-bot/in-process-runtime";
import {
  IN_PROCESS_RUNTIME_VERSION,
  SANDBOX_RUNTIME_VERSION,
} from "@/lib/soko-bot/runtime-version";
import {
  announceTurn,
  closeTurn,
  failTurn,
  RuntimeEventLog,
  runtimeEvent,
} from "@/lib/soko-bot/turn-loop";
import { sandboxCredentials } from "@/lib/vercel-sandbox-credentials";
import { issueTurnToken } from "./turn-token";

/** The runner lives on the VM's own disk, outside the bot's workspace. */
const RUNNER_PATH = "/vercel/sandbox/.soko-bot/runner.mjs";
/** Mount point of the bot's Drive: the only thing that outlives a turn. */
export const SANDBOX_WORKSPACE = "/vercel/sandbox/workspace";
const SANDBOX_IMAGE = "vercel/sandbox/universal";
/** EU: workspaces and VMs stay in Frankfurt, like the model routing. */
const SANDBOX_REGION = "fra1";
const SANDBOX_VCPUS = 2;
const SANDBOX_DEADLINE_GRACE_MS = 60_000;

/**
 * Private and link-local ranges: nothing inside our infrastructure. The
 * sandbox firewall takes IPv4 CIDRs only (it rejects `fc00::/7`).
 */
const DENIED_SUBNETS = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "169.254.0.0/16",
  "100.64.0.0/10",
];

export function turnSandboxName(turnId: string): string {
  return `soko-bot-turn-${turnId}`;
}

function workspaceDriveName(sokoBotId: string): string {
  return `soko-bot-${sokoBotId}`;
}

/** The public origin sandboxes call Core on. */
export function runtimePublicUrl(): string {
  return (
    getEnv().SOKO_BOT_RUNTIME_PUBLIC_URL ?? getBetterAuthPublicBaseUrl()
  ).replace(/\/$/, "");
}

let runnerSource: Promise<Buffer> | null = null;

/** The bundled runner, built beside Core as `dist/soko-bot-runner.mjs`. */
function loadRunner(): Promise<Buffer> {
  runnerSource ??= readFile(
    new URL("./soko-bot-runner.mjs", import.meta.url),
  ).catch(() => {
    // Development: Core runs from source; the runner is built into dist/.
    return readFile(
      new URL("../../../../dist/soko-bot-runner.mjs", import.meta.url),
    );
  });
  return runnerSource.catch((error) => {
    runnerSource = null;
    throw error;
  });
}

/**
 * Open internet for research, nothing inside our network, and requests to this
 * turn's Core endpoints carry its token — added by the proxy, so no process in
 * the VM ever holds it. The VM lives for this turn only.
 */
function networkPolicy(turnId: string, token: string): NetworkPolicy {
  const core = new URL(runtimePublicUrl());
  return {
    allow: {
      [core.hostname]: [
        {
          match: {
            path: { startsWith: `/v1/soko-bot-runtime/turns/${turnId}/` },
          },
          transform: [{ headers: { [SOKO_BOT_TURN_TOKEN_HEADER]: token } }],
        },
      ],
      "*": [],
    },
    subnets: { deny: DENIED_SUBNETS },
  };
}

function isSandboxNotFound(error: unknown): boolean {
  return (
    error instanceof Error &&
    "response" in error &&
    typeof error.response === "object" &&
    error.response !== null &&
    "status" in error.response &&
    error.response.status === 404
  );
}

/** A cutover obligation is complete when the VM is gone or its lifetime has elapsed. */
export async function confirmTurnSandboxStopped(
  turnId: string,
  deadlineAt?: Date,
): Promise<void> {
  if (
    deadlineAt &&
    (await databaseNow()).getTime() >=
      deadlineAt.getTime() + SANDBOX_DEADLINE_GRACE_MS
  )
    return;
  const signal = AbortSignal.timeout(10_000);
  let sandbox: Sandbox;
  try {
    sandbox = await Sandbox.get({
      ...sandboxCredentials(),
      name: turnSandboxName(turnId),
      resume: false,
      signal,
    });
  } catch (error) {
    if (isSandboxNotFound(error)) return;
    throw error;
  }
  const ended = ["stopped", "failed", "aborted"];
  if (ended.includes(sandbox.status)) return;
  const final = await sandbox.stop({ signal });
  if (!ended.includes(final.status))
    throw new Error("Sandbox stop is still pending");
}

export async function stopTurnSandbox(turnId: string): Promise<void> {
  try {
    await confirmTurnSandboxStopped(turnId);
  } catch (error) {
    // A turn's settlement or cancel request, or the launch in the background.
    recordCoreWarning(
      { operation: "soko_bot_sandbox_stop" },
      {
        message: "Could not stop a Soko Bot turn's sandbox",
        why: "Vercel Sandbox did not find or stop the VM",
        fix: "Nothing: the VM stops itself at its timeout, which only costs its remaining run time.",
        cause: error,
      },
      { turnId },
    );
  }
}

/**
 * The bot's persistent workspace. A Drive attaches to one VM at a time, so a
 * VM an earlier turn left running — crashed, cancelled, never stopped — is
 * stopped first; nothing a previous turn started survives into this one.
 */
async function workspaceDrive(sokoBotId: string): Promise<Drive> {
  const drive = await Drive.getOrCreate({
    ...sandboxCredentials(),
    name: workspaceDriveName(sokoBotId),
    region: SANDBOX_REGION,
  });
  const holder = drive.currentSandboxName;
  if (holder) {
    try {
      const sandbox = await Sandbox.get({
        ...sandboxCredentials(),
        name: holder,
      });
      await sandbox.stop();
    } catch (error) {
      // Vercel deletes a stopped non-persistent VM after 14 idle days.
      if (!isSandboxNotFound(error)) throw error;
    }
  }
  return drive;
}

async function launch(sessionId: string, input: RuntimeTurnInput) {
  const log = new RuntimeEventLog(input.turnId, sessionId);
  try {
    const turn = await prisma.sokoBotTurn.findUniqueOrThrow({
      where: { id: input.turnId },
      select: { deadlineAt: true, parentTurnId: true },
    });
    const token = issueTurnToken({
      turnId: input.turnId,
      sessionId,
      reconciliationLeaseToken: input.reconciliationLeaseToken,
      expiresAt: turn.deadlineAt.getTime() + SANDBOX_DEADLINE_GRACE_MS,
    });
    // A background run works on its own disk: the Drive attaches to one VM
    // at a time, and taking it would stop the chat's turn (or be stopped by
    // the next one). What a run needs goes in its brief; what it makes goes
    // to Files, tables, Tasks or its answer.
    const background = Boolean(turn.parentTurnId);
    const drive = background ? null : await workspaceDrive(input.sokoBotId);
    const sandbox = await Sandbox.create({
      ...sandboxCredentials(),
      name: turnSandboxName(input.turnId),
      // Never resumed: a persistent VM leaves a billed snapshot for 30 days.
      persistent: false,
      image: SANDBOX_IMAGE,
      region: SANDBOX_REGION,
      resources: { vcpus: SANDBOX_VCPUS },
      timeout: Math.max(
        SANDBOX_DEADLINE_GRACE_MS,
        turn.deadlineAt.getTime() -
          (await databaseNow()).getTime() +
          SANDBOX_DEADLINE_GRACE_MS,
      ),
      networkPolicy: networkPolicy(input.turnId, token),
      ...(drive ? { mounts: { [SANDBOX_WORKSPACE]: drive } } : {}),
      tags: { app: "soko-bot", bot: input.sokoBotId },
    });
    // mkDir is not recursive and its parent may not exist yet.
    if (!drive)
      await sandbox.runCommand({
        cmd: "mkdir",
        args: ["-p", SANDBOX_WORKSPACE],
      });
    await sandbox.writeFiles([
      { path: RUNNER_PATH, content: await loadRunner() },
    ]);
    await sandbox.runCommand({
      cmd: "node",
      args: [RUNNER_PATH],
      cwd: SANDBOX_WORKSPACE,
      env: {
        SOKO_BOT_CORE_URL: runtimePublicUrl(),
        SOKO_BOT_TURN_ID: input.turnId,
      },
      detached: true,
    });
  } catch (error) {
    // Started in `waitUntil`, so its own event. Only safe fields: the
    // sandbox request carries the turn's token in its network policy.
    emitCoreError(
      { operation: "soko_bot_sandbox_launch" },
      {
        message: "Could not start a Soko Bot turn's sandbox",
        why: "Creating the Vercel Sandbox VM, its Drive or the runner failed",
        fix: "The turn is failed with code sandbox_launch_failed, and its turn.failed event has the error. Check the Vercel Sandbox credentials and quota if it repeats.",
      },
      { turnId: input.turnId, failure: messageSafeErrorFields(error) },
    );
    // The drain binds a turn on `turn.started` + `message.received` and skips
    // anything before them, so a turn that failed before the runner started
    // has to announce itself first or it sits RUNNING until the watchdog.
    await announceTurn(log, input.message).catch(() => undefined);
    await failTurn(log, {
      code: "sandbox_launch_failed",
      message:
        error instanceof Error ? error.message : "Could not start the sandbox",
    });
    await closeTurn(log, input.reconciliationLeaseToken);
    await stopTurnSandbox(input.turnId);
  }
}

/**
 * Each turn runs in a fresh Vercel Sandbox VM with the bot's Drive mounted as
 * its workspace: the web, a shell and files that persist, and nothing else
 * that does. Core starts the runner and serves it over `/v1/soko-bot-runtime`;
 * turn state, events and settlement are shared with the in-process runtime.
 */
export class SandboxSokoBotRuntime implements SokoBotRuntime {
  async createSession(input: RuntimeTurnInput): Promise<RuntimeTurnRef> {
    // A guest turn gets no VM: no owner disk, shell, keys or setup commands.
    const turn = await prisma.sokoBotTurn.findUnique({
      where: { id: input.turnId },
      select: {
        askedByUserId: true,
        sokoBot: { select: { userId: true } },
        contextSnapshot: { select: { packet: true } },
      },
    });
    if (!turn || isGuestTurn(turn))
      return new InProcessSokoBotRuntime().createSession(input);
    const sessionId = input.sessionId ?? `sess_${randomUUID()}`;
    // The caller is answering a user; the VM starts in the background.
    waitUntil(runAsBackgroundWork(() => launch(sessionId, input)));
    return {
      sessionId,
      runtimeVersion: SANDBOX_RUNTIME_VERSION,
      acceptedAt: new Date().toISOString(),
    };
  }

  streamEvents(
    input: RuntimeEventStreamInput,
  ): AsyncIterable<IndexedRuntimeEvent> {
    return streamStoredEvents(input);
  }

  async cancelTurn(input: RuntimeCancelInput): Promise<void> {
    await cancelStoredTurn(input);
    // A cancelled runner exits on its next call to Core; stopping the VM also
    // ends anything it started.
    const turn = await prisma.sokoBotTurn.findFirst({
      where: { eveSessionId: input.sessionId },
      select: { id: true, runtimeVersion: true },
    });
    if (!turn) return;
    if (turn.runtimeVersion !== IN_PROCESS_RUNTIME_VERSION)
      waitUntil(runAsBackgroundWork(() => stopTurnSandbox(turn.id)));
    // The runner exits without reporting, so nothing else marks the session
    // idle and the reconciler never settles: a stopped background run stayed
    // CANCEL_REQUESTED until its six-hour deadline failed it.
    await new RuntimeEventLog(turn.id, input.sessionId).append(
      runtimeEvent("session.waiting", {}),
    );
  }

  resetSession(input: RuntimeResetInput): Promise<void> {
    return resetStoredSession(input);
  }

  inspectSession(input: RuntimeInspectInput): Promise<RuntimeHealth> {
    return inspectStoredSession(input, SANDBOX_RUNTIME_VERSION);
  }
}
