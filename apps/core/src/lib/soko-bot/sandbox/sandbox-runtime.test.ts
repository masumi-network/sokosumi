import { beforeEach, describe, expect, it, vi } from "vitest";

const pending: Promise<unknown>[] = [];
const {
  findAudienceMock,
  createEventMock,
  createSandboxMock,
  driveGetOrCreateMock,
  getSandboxMock,
  reconcileRuntimeCompletionMock,
} = vi.hoisted(() => ({
  findAudienceMock: vi.fn(),
  createEventMock: vi.fn(),
  createSandboxMock: vi.fn(),
  driveGetOrCreateMock: vi.fn(),
  getSandboxMock: vi.fn(),
  reconcileRuntimeCompletionMock: vi.fn(),
}));

// PostgreSQL's clock is the test clock here.
vi.mock("@/lib/db/database-now", () => ({
  databaseNow: async () => new Date(),
}));
vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => pending.push(promise)),
}));
vi.mock("@vercel/sandbox", () => ({
  Sandbox: { create: createSandboxMock, get: getSandboxMock },
  Drive: { getOrCreate: driveGetOrCreateMock },
}));
vi.mock("node:fs/promises", () => ({
  readFile: readFileMock,
}));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    BETTER_AUTH_SECRET: "secret",
    SOKO_BOT_RUNTIME_PUBLIC_URL: "https://core.example.com",
  }),
  getBetterAuthPublicBaseUrl: () => "https://core.example.com",
}));
vi.mock("@/lib/db/prisma", () => {
  const client = {
    sokoBotTurn: {
      findFirst: sokoBotTurnFindFirstMock,
      findUnique: findAudienceMock,
      findUniqueOrThrow: sokoBotTurnFindUniqueOrThrowMock,
    },
    sokoBotRuntimeEvent: {
      create: createEventMock,
      findFirst: sokoBotRuntimeEventFindFirstMock,
    },
  };
  return {
    default: {
      ...client,
      $transaction: (operation: (tx: unknown) => Promise<unknown>) =>
        operation({ ...client, $executeRaw: vi.fn() }),
    },
  };
});
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: {
    reconcileRuntimeCompletion: reconcileRuntimeCompletionMock,
  },
}));

import { InProcessSokoBotRuntime } from "@/lib/soko-bot/in-process-runtime";
import { expectCoreLogWhys } from "@/test/core-log";
import {
  confirmTurnSandboxStopped,
  SandboxSokoBotRuntime,
} from "./sandbox-runtime";

const sokoBotTurnFindUniqueOrThrowMock = vi.hoisted(() => vi.fn());

const {
  readFileMock,
  sokoBotTurnFindFirstMock,
  sokoBotRuntimeEventFindFirstMock,
} = vi.hoisted(() => ({
  readFileMock: vi.fn(),
  sokoBotTurnFindFirstMock: vi.fn(),
  sokoBotRuntimeEventFindFirstMock: vi.fn(),
}));

const turn = {
  sessionId: null,
  turnId: "turn_2",
  message: "Plan the launch",
  userId: "user_1",
  sokoBotId: "bot_1",
  workspaceId: "workspace_1",
};

beforeEach(() => {
  sokoBotTurnFindUniqueOrThrowMock.mockResolvedValue({
    deadlineAt: new Date(Date.now() + 900_000),
  });
  findAudienceMock.mockResolvedValue({
    askedByUserId: null,
    sokoBot: { userId: "owner" },
    contextSnapshot: { packet: { trigger: { askedBy: { kind: "OWNER" } } } },
  });
  readFileMock.mockResolvedValue(Buffer.from("runner"));
  sokoBotTurnFindFirstMock.mockResolvedValue({
    id: "turn_2",
    runtimeVersion: "in-process-1",
  });
  sokoBotRuntimeEventFindFirstMock.mockResolvedValue(null);
});

describe("SandboxSokoBotRuntime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pending.length = 0;
    createEventMock.mockResolvedValue({});
    getSandboxMock.mockResolvedValue({
      status: "running",
      stop: vi.fn(async () => ({ status: "stopped" })),
    });
  });

  it("keeps an ambiguous personal turn off the owner's sandbox disk", async () => {
    findAudienceMock.mockResolvedValue({
      askedByUserId: null,
      sokoBot: { userId: "owner" },
      contextSnapshot: null,
    });
    const inProcess = vi
      .spyOn(InProcessSokoBotRuntime.prototype, "createSession")
      .mockResolvedValue({
        sessionId: "in-core",
        runtimeVersion: "in-process-1",
        acceptedAt: "",
      });
    try {
      await new SandboxSokoBotRuntime().createSession(turn);
      expect(inProcess).toHaveBeenCalledWith(turn);
      expect(pending).toHaveLength(0);
      expect(driveGetOrCreateMock).not.toHaveBeenCalled();
      expect(createSandboxMock).not.toHaveBeenCalled();
    } finally {
      inProcess.mockRestore();
    }
  });

  it("recognises the SDK's 404 without a global Response instance", async () => {
    const { APIError } =
      await vi.importActual<typeof import("@vercel/sandbox")>(
        "@vercel/sandbox",
      );
    const response = { status: 404, statusText: "Not Found" } as Response;
    getSandboxMock.mockRejectedValueOnce(new APIError(response));
    await expect(
      confirmTurnSandboxStopped(turn.turnId),
    ).resolves.toBeUndefined();
  });

  it("requires a terminal VM state after a stop", async () => {
    const stop = vi
      .fn()
      .mockResolvedValueOnce({ status: "stopping" })
      .mockResolvedValueOnce({ status: "stopped" });
    getSandboxMock.mockResolvedValue({ status: "running", stop });
    await expect(confirmTurnSandboxStopped(turn.turnId)).rejects.toThrow(
      "still pending",
    );
    await expect(
      confirmTurnSandboxStopped(turn.turnId),
    ).resolves.toBeUndefined();
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("closes a cancelled turn so it settles without its runner", async () => {
    await new SandboxSokoBotRuntime().cancelTurn({
      sessionId: "sess_1",
      eveTurnId: "turn_2",
    });
    expect(getSandboxMock).not.toHaveBeenCalled();
    const types = createEventMock.mock.calls.map(
      ([args]) => (args as { data: { type: string } }).data.type,
    );
    expect(types).toEqual(["turn.cancelled", "session.waiting"]);
  });

  it("runs each turn in a new VM, after stopping any VM still on the workspace", async () => {
    const staleStop = vi.fn();
    getSandboxMock.mockResolvedValueOnce({ stop: staleStop });
    driveGetOrCreateMock.mockResolvedValue({
      currentSandboxName: "soko-bot-turn-turn_1",
    });
    const runCommand = vi.fn();
    createSandboxMock.mockResolvedValue({
      writeFiles: vi.fn(),
      runCommand,
    });

    await new SandboxSokoBotRuntime().createSession(turn);
    await Promise.all(pending);

    expect(getSandboxMock).toHaveBeenCalledWith(
      expect.objectContaining({ name: "soko-bot-turn-turn_1" }),
    );
    expect(staleStop).toHaveBeenCalled();
    const created = createSandboxMock.mock.calls[0]?.[0];
    expect(created).toMatchObject({
      name: "soko-bot-turn-turn_2",
      persistent: false,
      region: "fra1",
      mounts: { "/vercel/sandbox/workspace": expect.anything() },
    });
    // The token rides the proxy for this turn's Core paths only.
    const coreRules = created.networkPolicy.allow["core.example.com"];
    expect(coreRules[0].match.path.startsWith).toBe(
      "/v1/soko-bot-runtime/turns/turn_2/",
    );
    expect(created.env).toBeUndefined();
    expect(runCommand.mock.calls[0]?.[0].env).toEqual({
      SOKO_BOT_CORE_URL: "https://core.example.com",
      SOKO_BOT_TURN_ID: "turn_2",
    });
  });

  it("starts a turn when the workspace's last VM is already deleted", async () => {
    getSandboxMock.mockRejectedValueOnce(
      Object.assign(new Error("Not Found"), { response: { status: 404 } }),
    );
    driveGetOrCreateMock.mockResolvedValue({
      currentSandboxName: "soko-bot-turn-turn_1",
    });
    createSandboxMock.mockResolvedValue({
      writeFiles: vi.fn(),
      runCommand: vi.fn(),
    });

    await new SandboxSokoBotRuntime().createSession(turn);
    await Promise.all(pending);

    expect(createSandboxMock).toHaveBeenCalledOnce();
    expect(createEventMock).not.toHaveBeenCalled();
  });

  it("settles a turn whose VM never started, so it does not sit RUNNING", async () => {
    const errors = expectCoreLogWhys(
      "error",
      "Could not start a Soko Bot turn's sandbox",
      ["Creating the Vercel Sandbox VM, its Drive or the runner failed"],
    );
    driveGetOrCreateMock.mockRejectedValue(new Error("Drive unavailable"));
    await new SandboxSokoBotRuntime().createSession({
      ...turn,
      reconciliationLeaseToken: "launch-lease",
    });
    await Promise.all(pending);

    // The drain binds on turn.started + message.received before it reads a
    // failure; without them the failure is skipped.
    expect(createEventMock.mock.calls.map((call) => call[0].data.type)).toEqual(
      [
        "session.started",
        "turn.started",
        "message.received",
        "turn.failed",
        "session.waiting",
      ],
    );
    expect(reconcileRuntimeCompletionMock).toHaveBeenCalledWith(
      "turn_2",
      expect.any(String),
      "launch-lease",
    );
    expect(errors[0]?.event).toMatchObject({
      operation: "soko_bot_sandbox_launch",
      turnId: "turn_2",
      failure: { errorName: "Error" },
    });
    expect(errors[0]?.cause).toBeUndefined();
  });
});
