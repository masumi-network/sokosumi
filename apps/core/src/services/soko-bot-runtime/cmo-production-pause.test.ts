import { getSokoBotVersion } from "@sokosumi/soko-bot";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  version: vi.fn(),
  seesPlan: vi.fn(),
  findCuso: vi.fn(),
  read: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
}));

vi.mock("@/services/soko-bot-version.service", () => ({
  resolveSokoBotVersion: mocks.version,
}));
vi.mock("@/services/cmo-cuso.service", () => ({
  findCusoForBot: mocks.findCuso,
}));
vi.mock("./cmo-reads", () => ({ turnSeesThePlan: mocks.seesPlan }));
vi.mock("../soko-bot-runtime.service", () => ({
  SokoBotRuntimeAuthorizationError: class extends Error {},
  SokoBotRuntimeValidationError: class extends Error {},
}));
vi.mock("@/services/cmo-production-pause.service", () => ({
  readCmoProductionPause: mocks.read,
  pauseCmoProduction: mocks.pause,
  resumeCmoProduction: mocks.resume,
}));

import { SokoBotRuntimeAuthorizationError } from "../soko-bot-runtime.service";
import { executeCmoProductionPauseTool } from "./cmo-production-pause";

const cuso = { projectId: "project-1", sokoBotId: "bot-1" };

type Context = Parameters<typeof executeCmoProductionPauseTool>[1];

function run(
  action: string,
  turn: Partial<Context["turn"]> = {},
  context: Partial<Omit<Context, "turn">> = {},
) {
  return executeCmoProductionPauseTool(
    {
      capability: "pause_production",
      input: { action },
      toolCallId: "call-1",
      turnId: "turn-1",
      sessionId: "session-1",
    },
    {
      askedByKind: "OWNER",
      ...context,
      turn: {
        id: "turn-1",
        sokoBotId: "bot-1",
        versionId: "cmo-v44",
        source: "CHAT",
        chainDepth: 0,
        ...turn,
      },
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.version.mockResolvedValue(getSokoBotVersion("cmo-v44"));
  mocks.seesPlan.mockResolvedValue(true);
  mocks.findCuso.mockResolvedValue(cuso);
});

describe("executeCmoProductionPauseTool", () => {
  it("pauses the turn's own month and says the stopped run and the posts that still go out", async () => {
    mocks.pause.mockResolvedValue({
      paused: true,
      pausedAt: "2026-12-21T20:00:00.000Z",
      alreadyPaused: false,
      stoppedRuns: 1,
      stoppedMedia: 2,
    });
    const result = await run("pause");
    expect(mocks.pause).toHaveBeenCalledWith(cuso);
    expect(result).toMatchObject({ action: "pause", paused: true });
    expect(result.note).toContain("The run making pieces was stopped.");
    expect(result.note).toContain(
      "2 pictures or videos being made were asked to stop. One the provider already finished is kept; a stopped one costs nothing.",
    );
    expect(result.note).toContain("Posts already scheduled still go out");
  });

  it("never says a run stopped when none was making pieces", async () => {
    mocks.pause.mockResolvedValue({
      paused: true,
      pausedAt: "2026-12-21T20:00:00.000Z",
      alreadyPaused: true,
      stoppedRuns: 0,
      stoppedMedia: 0,
    });
    const { note } = await run("pause");
    expect(note).toContain("The month was already paused.");
    expect(note).toContain("No run was making pieces.");
    expect(note).not.toContain("asked to stop");
  });

  it("resumes, and says plainly when the month was not paused", async () => {
    mocks.resume.mockResolvedValue({
      paused: false,
      pausedAt: null,
      wasPaused: false,
    });
    expect((await run("resume")).note).toBe(
      "The month was not paused; nothing changed.",
    );
  });

  it.each([
    ["a schedule", { source: "SCHEDULE" }],
    ["a background run", { chainDepth: 1 }],
  ] as const)("refuses a pause from %s", async (_, turn) => {
    await expect(run("pause", turn as never)).rejects.toBeInstanceOf(
      SokoBotRuntimeAuthorizationError,
    );
    expect(mocks.pause).not.toHaveBeenCalled();
  });

  it("refuses another assistant, but lets any turn read the status", async () => {
    await expect(
      run("resume", {}, { askedByKind: "ASSISTANT" }),
    ).rejects.toBeInstanceOf(SokoBotRuntimeAuthorizationError);
    mocks.read.mockResolvedValue({ paused: false, pausedAt: null });
    expect(await run("status", { source: "SCHEDULE" })).toMatchObject({
      action: "status",
      paused: false,
    });
  });

  it("pauses only on a version with the pause, but resumes on any", async () => {
    mocks.version.mockResolvedValue(getSokoBotVersion("cmo-v43"));
    await expect(run("pause")).rejects.toBeInstanceOf(
      SokoBotRuntimeAuthorizationError,
    );
    mocks.resume.mockResolvedValue({
      paused: false,
      pausedAt: null,
      wasPaused: true,
    });
    expect(await run("resume", { versionId: "cmo-v43" })).toMatchObject({
      action: "resume",
      wasPaused: true,
    });
    expect(mocks.resume).toHaveBeenCalledWith(cuso);
  });
});
