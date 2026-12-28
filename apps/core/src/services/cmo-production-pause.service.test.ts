import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  steps: [] as string[],
  pausedAt: null as Date | null,
  updateMany: vi.fn(),
  cancel: vi.fn(),
  cancelMedia: vi.fn(),
  kick: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: async (work: (tx: unknown) => Promise<unknown>) =>
      work({
        $executeRaw: async (strings: TemplateStringsArray) => {
          mocks.steps.push(
            strings.join("?").includes("pg_advisory_xact_lock")
              ? "lock"
              : "sql",
          );
          return 1;
        },
        project: {
          findUniqueOrThrow: async () => {
            mocks.steps.push("read");
            return { cmoProductionPausedAt: mocks.pausedAt };
          },
          update: async ({
            data,
          }: {
            data: { cmoProductionPausedAt: Date };
          }) => {
            mocks.steps.push("update");
            mocks.pausedAt = data.cmoProductionPausedAt;
            return { cmoProductionPausedAt: mocks.pausedAt };
          },
        },
      }),
    project: { updateMany: mocks.updateMany },
  },
}));
vi.mock("@/services/soko-bot-control-plane.service", () => ({
  sokoBotControlPlane: { cancelCmoProductionTurns: mocks.cancel },
}));
vi.mock("@/services/image-studio-jobs.service", () => ({
  cancelCmoMonthJobs: mocks.cancelMedia,
}));
vi.mock("@/services/cmo-production.service", () => ({
  cmoProductionLockKey: (id: string) => `cmo-production:${id}`,
  kickCmoProduction: mocks.kick,
}));

import {
  pauseCmoProduction,
  resumeCmoProduction,
} from "./cmo-production-pause.service";

const cuso = { sokoBotId: "bot-1", projectId: "project-1" };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.steps = [];
  mocks.pausedAt = null;
});

describe("pauseCmoProduction", () => {
  it("sets the pause under the run-start lock, then stops the runs and the media making pieces", async () => {
    mocks.cancel.mockResolvedValue(1);
    mocks.cancelMedia.mockResolvedValue(2);
    const result = await pauseCmoProduction(cuso);
    expect(mocks.steps).toEqual(["lock", "read", "update"]);
    expect(mocks.cancel).toHaveBeenCalledWith("bot-1");
    expect(mocks.cancelMedia).toHaveBeenCalledWith("project-1");
    expect(result).toMatchObject({
      paused: true,
      alreadyPaused: false,
      stoppedRuns: 1,
      stoppedMedia: 2,
    });
  });

  it("keeps the first pause's time and still stops a run left going", async () => {
    mocks.pausedAt = new Date("2026-12-21T19:00:00.000Z");
    mocks.cancel.mockResolvedValue(0);
    mocks.cancelMedia.mockResolvedValue(0);
    const result = await pauseCmoProduction(cuso);
    expect(mocks.steps).toEqual(["lock", "read"]);
    expect(mocks.cancel).toHaveBeenCalledWith("bot-1");
    expect(result).toMatchObject({
      alreadyPaused: true,
      pausedAt: "2026-12-21T19:00:00.000Z",
      stoppedRuns: 0,
    });
  });
});

describe("resumeCmoProduction", () => {
  it("moves the month on only when it was paused", async () => {
    mocks.updateMany.mockResolvedValueOnce({ count: 1 });
    expect(await resumeCmoProduction(cuso)).toMatchObject({ wasPaused: true });
    expect(mocks.kick).toHaveBeenCalledWith("bot-1");
    mocks.kick.mockClear();
    mocks.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await resumeCmoProduction(cuso)).toMatchObject({
      wasPaused: false,
    });
    expect(mocks.kick).not.toHaveBeenCalled();
  });
});
