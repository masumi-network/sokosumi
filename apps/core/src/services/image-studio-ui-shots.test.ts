import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectCoreLog } from "@/test/core-log";
import { drainWaitUntil } from "@/test/wait-until";

const mocks = vi.hoisted(() => ({
  env: { UI_SHOTS_ENABLED: true } as Record<string, unknown>,
  isEvalWorkspace: vi.fn(async (_workspaceId: string) => false),
  create: vi.fn(),
  findUnique: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  count: vi.fn(async () => 0),
  makeUiShots: vi.fn(),
  writeStudioDriveFile: vi.fn(),
  requireProjectAccessForUser: vi.fn(),
  waitUntil: vi.fn(),
}));

vi.mock("@vercel/functions", () => ({ waitUntil: mocks.waitUntil }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    WEB_APP_BASE_URL: "http://localhost:3000",
    CMO_APP_BASE_URL: "https://app.cmo.xyz",
    ...mocks.env,
  }),
  getBetterAuthPublicBaseUrl: () => "http://localhost:3001",
}));
vi.mock("@/lib/evals/eval-guard", () => ({
  isEvalWorkspaceNow: (_db: unknown, workspaceId: string) =>
    mocks.isEvalWorkspace(workspaceId),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectImageJob: {
      create: mocks.create,
      findUnique: mocks.findUnique,
      findUniqueOrThrow: mocks.findUniqueOrThrow,
      update: mocks.update,
      updateMany: mocks.updateMany,
      count: mocks.count,
    },
  },
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
    run((await import("@/lib/db/prisma")).default),
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: async () => ({ organizationId: "org-1" }),
  requireProjectAccessForUser: mocks.requireProjectAccessForUser,
}));
vi.mock("@/lib/image-studio/blob-store", () => ({
  requireStudioBlobToken: () => "token",
  readStudioBlobToken: () => "token",
  studioPut: vi.fn(),
}));
vi.mock("@/lib/ui-shots/make", () => ({ makeUiShots: mocks.makeUiShots }));
vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: vi.fn(),
  writeStudioDriveFile: mocks.writeStudioDriveFile,
}));

import { createNetworkScope } from "@/lib/db/network-scope";
import { UI_SHOTS_TOO_LONG, UiShotsError } from "@/lib/ui-shots/errors";
import { createUiShotsJob, UI_SHOTS_MODEL } from "./image-studio-jobs.service";

const scope = createNetworkScope("mainnet");
const input = {
  projectId: "project-1",
  workspaceId: "workspace-1",
  userId: "user-1",
  sessionId: null,
  url: "https://www.example.com/",
  spec: { shape: "16:9", style: "pan", stills: 2 } as const,
  idempotencyKey: "shots-1",
};

beforeEach(() => {
  mocks.env.UI_SHOTS_ENABLED = true;
  mocks.isEvalWorkspace.mockResolvedValue(false);
  mocks.findUnique.mockResolvedValue(null);
  mocks.create.mockImplementation(async ({ data }) => ({
    id: "job-1",
    falRequestId: null,
    ...data,
  }));
  mocks.findUniqueOrThrow.mockImplementation(
    async () => mocks.create.mock.results.at(-1)!.value,
  );
  mocks.updateMany.mockResolvedValue({ count: 1 });
  mocks.update.mockImplementation(async ({ data }) => ({
    ...(await mocks.create.mock.results.at(-1)!.value),
    ...data,
  }));
});

async function refusal(run: () => Promise<unknown>): Promise<string> {
  const error = await run().catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(HTTPException);
  expect((error as HTTPException).status).toBe(422);
  return (error as HTTPException).message;
}

describe("starting a UI shots job", () => {
  it("is refused while UI_SHOTS_ENABLED is off", async () => {
    mocks.env.UI_SHOTS_ENABLED = false;
    expect(await refusal(() => createUiShotsJob(scope, input))).toBe(
      "UI shots are not available yet.",
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    ["http://www.example.com/", "UI shots film https pages only."],
    ["https://10.1.2.3/", "UI shots film public websites only."],
    [
      "https://app.sokosumi.com/",
      "UI shots cannot film Sokosumi or CMO.xyz pages.",
    ],
    [
      "https://www.example.com/login",
      "UI shots film public pages, not sign-in or account pages.",
    ],
  ])("refuses %s before any row exists", async (url, message) => {
    expect(
      await refusal(() => createUiShotsJob(scope, { ...input, url })),
    ).toBe(message);
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.makeUiShots).not.toHaveBeenCalled();
  });

  it("is Mainnet only", async () => {
    await expect(
      createUiShotsJob({ network: "preprod" } as never, input),
    ).rejects.toThrow("Expected the Mainnet scope");
  });

  it("reserves a free Core-made video row and runs it after the response", async () => {
    mocks.makeUiShots.mockRejectedValue(
      new UiShotsError(
        "refused",
        "This site's robots.txt asks not to be captured.",
      ),
    );
    const job = await createUiShotsJob(scope, input);
    expect(job.status).toBe("RUNNING");
    expect(mocks.create.mock.calls[0]![0].data).toMatchObject({
      kind: "TEXT_TO_VIDEO",
      model: UI_SHOTS_MODEL,
      chargedCents: 0n,
      settings: {
        aspectRatio: "16:9",
        durationSeconds: 9,
        uiShots: { urls: ["https://www.example.com/"], spec: input.spec },
      },
    });
    expect(mocks.waitUntil).toHaveBeenCalledTimes(1);
  });
});

describe("a UI shots run", () => {
  it("past its budget fails with the reason, storing and charging nothing", async () => {
    mocks.makeUiShots.mockRejectedValue(
      new UiShotsError("too_long", UI_SHOTS_TOO_LONG),
    );
    const warnings = expectCoreLog("warn", "Could not make UI shots");
    await createUiShotsJob(scope, input);
    await drainWaitUntil();

    expect(mocks.makeUiShots).toHaveBeenCalledWith({
      urls: ["https://www.example.com/"],
      spec: input.spec,
      evalLane: false,
      budgetMs: 240_000,
    });
    expect(mocks.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: "job-1",
        status: { in: ["QUEUED", "RUNNING", "SUBMISSION_UNCERTAIN"] },
      },
      data: expect.objectContaining({
        status: "FAILED",
        error: UI_SHOTS_TOO_LONG,
        failureReason: "request_not_supported",
      }),
    });
    expect(mocks.writeStudioDriveFile).not.toHaveBeenCalled();
    expect(mocks.requireProjectAccessForUser).not.toHaveBeenCalled();
    expect(warnings[0]?.why).toBe(
      "Capturing, rendering and encoding ran past the job's budget",
    );
  });

  it("puts the stills in Files, records them, then settles the video", async () => {
    const video = new Uint8Array([1, 2, 3]);
    mocks.makeUiShots.mockResolvedValue({
      video,
      stills: [new Uint8Array([4]), new Uint8Array([5])],
      seconds: 9,
      width: 1920,
      height: 1080,
    });
    mocks.requireProjectAccessForUser.mockResolvedValue({
      organizationId: "org-1",
    });
    mocks.writeStudioDriveFile
      .mockResolvedValueOnce({ id: "file-1" })
      .mockResolvedValueOnce({ id: "file-2" });
    mocks.findUnique.mockImplementation(async (args) =>
      args.where.projectId_idempotencyKey
        ? null
        : // Settlement finds the asset already stored and stops there.
          args.include?.asset
          ? { asset: { id: "asset-1" } }
          : {
              projectId: "project-1",
              workspaceId: "workspace-1",
              requestedByUserId: "user-1",
            },
    );
    await createUiShotsJob(scope, input);
    await drainWaitUntil();

    expect(mocks.writeStudioDriveFile).toHaveBeenCalledTimes(2);
    expect(mocks.writeStudioDriveFile.mock.calls[0]![0]).toMatchObject({
      workspaceId: "workspace-1",
      organizationId: "org-1",
      userId: "user-1",
      name: "ui-shot-job1-1.png",
      contentType: "image/png",
    });
    expect(mocks.update).toHaveBeenLastCalledWith({
      where: { id: "job-1" },
      data: {
        settings: expect.objectContaining({
          uiShots: expect.objectContaining({
            stillFileIds: ["file-1", "file-2"],
          }),
        }),
      },
      select: { id: true },
    });
    expect(mocks.findUnique).toHaveBeenLastCalledWith({
      where: { id: "job-1" },
      include: { asset: { select: { id: true } } },
    });
  });

  it("in an eval lane films the eval web world, never the stub", async () => {
    mocks.isEvalWorkspace.mockResolvedValue(true);
    mocks.makeUiShots.mockRejectedValue(
      new UiShotsError("refused", "This page is not in the eval web world."),
    );
    await createUiShotsJob(scope, {
      ...input,
      url: "https://cal.com/pricing",
    });
    await drainWaitUntil();
    expect(mocks.makeUiShots).toHaveBeenCalledWith(
      expect.objectContaining({
        urls: ["https://cal.com/pricing"],
        evalLane: true,
      }),
    );
    // Not the media stub's settlement: the row never got a stub request id.
    expect(mocks.update).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ falRequestId: expect.anything() }),
      }),
    );
  });

  it("in an eval lane refuses a page outside the eval web world", async () => {
    mocks.isEvalWorkspace.mockResolvedValue(true);
    expect(await refusal(() => createUiShotsJob(scope, input))).toBe(
      "In an eval lane UI shots film eval web world pages only.",
    );
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
