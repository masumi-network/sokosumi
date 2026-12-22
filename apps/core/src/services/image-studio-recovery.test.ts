import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Regressions for the recovery defects an independent review reproduced.
 *
 * Each test here failed before the corresponding fix. They are about money and
 * access, not shape: a paid request must not be abandoned because a socket
 * hiccuped, a reservation must not strand a project's concurrency for ever,
 * and an image must not be published to somebody who has lost access.
 */

const {
  jobFindUniqueMock,
  jobFindManyMock,
  jobUpdateMock,
  jobUpdateManyMock,
  jobCountMock,
  jobCreateMock,
  jobFindUniqueOrThrowMock,
  assetFindUniqueMock,
  fetchQueueStatusMock,
  fetchQueueResultMock,
  cancelQueuedMock,
  downloadMediaMock,
  submitToQueueMock,
  requireProjectAccessMock,
  requireProjectAccessForUserMock,
  getEnvMock,
  putMock,
} = vi.hoisted(() => ({
  jobFindUniqueMock: vi.fn(),
  jobFindManyMock: vi.fn(),
  jobUpdateMock: vi.fn(),
  jobUpdateManyMock: vi.fn(),
  jobCountMock: vi.fn(),
  jobCreateMock: vi.fn(),
  jobFindUniqueOrThrowMock: vi.fn(),
  assetFindUniqueMock: vi.fn(),
  fetchQueueStatusMock: vi.fn(),
  fetchQueueResultMock: vi.fn(),
  cancelQueuedMock: vi.fn(),
  downloadMediaMock: vi.fn(),
  submitToQueueMock: vi.fn(),
  requireProjectAccessMock: vi.fn(),
  requireProjectAccessForUserMock: vi.fn(),
  getEnvMock: vi.fn(),
  putMock: vi.fn(),
}));

vi.mock("@/services/image-studio-drive.service", () => ({
  publishStudioAssetToFiles: vi.fn(),
}));
vi.mock("@/config/env", () => ({
  getEnv: getEnvMock,
  getBetterAuthPublicBaseUrl: () => "https://core.example.com",
}));
vi.mock("@vercel/blob", () => ({ put: putMock }));
vi.mock("@/lib/db/prisma", async () => {
  const { withSubmitLeaseFilter } = await import("@/test/reservation-sweep");
  const client = {
    projectImageJob: {
      findUnique: jobFindUniqueMock,
      findUniqueOrThrow: jobFindUniqueOrThrowMock,
      findMany: withSubmitLeaseFilter(jobFindManyMock),
      // No shape of a delivered video waits to be cut.
      findFirst: vi.fn().mockResolvedValue(null),
      update: jobUpdateMock,
      updateMany: jobUpdateManyMock,
      count: jobCountMock,
      create: jobCreateMock,
    },
    projectImageAsset: {
      findUnique: assetFindUniqueMock,
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn(),
    },
    project: { findUnique: vi.fn() },
    projectImagePromptSnapshot: { upsert: vi.fn() },
    $transaction: (run: (tx: unknown) => unknown) => run(client),
  };
  return { default: client };
});
vi.mock("@/lib/db/transaction", async () => ({
  ...(await vi.importActual<typeof import("@/lib/db/transaction")>(
    "@/lib/db/transaction",
  )),
  serializableTransaction: async (run: (tx: unknown) => Promise<unknown>) =>
    await run((await import("@/lib/db/prisma")).default),
}));
vi.mock("@/lib/image-studio/access", () => ({
  requireProjectAccess: requireProjectAccessMock,
  requireProjectAccessForUser: requireProjectAccessForUserMock,
}));
vi.mock("@/lib/image-studio/fal-client", async () => ({
  ...(await vi.importActual<typeof import("@/lib/image-studio/fal-client")>(
    "@/lib/image-studio/fal-client",
  )),
  fetchQueueStatus: fetchQueueStatusMock,
  fetchQueueResult: fetchQueueResultMock,
  cancelQueued: cancelQueuedMock,
  downloadMedia: downloadMediaMock,
  submitToQueue: submitToQueueMock,
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: vi.fn(),
}));

import type { MainnetScope } from "@/lib/db/network-scope";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { imageModel } from "@/lib/image-studio/catalog";
import {
  cancelCmoMonthJobs,
  POLL_PROVIDER_READ_AFTER_MS,
  reconcileJob,
  reconcileProjectJobs,
  recoverUnclaimedReservations,
  requestCancel,
  settleWithMedia,
} from "@/services/image-studio-jobs.service";
import { expectCoreLog, expectCoreLogWhys } from "@/test/core-log";

/** The charge's Network, handed down as the entry point would. */
const scope = { network: "mainnet" } as MainnetScope;

/** The default model's generate endpoint, from the catalog. */
const DEFAULT_IMAGE_ENDPOINT_GENERATE = imageModel().generateEndpoint;

function queuedJob(overrides: Record<string, unknown> = {}) {
  return {
    id: "job-1",
    projectId: "project-1",
    workspaceId: "workspace-1",
    requestedByUserId: "user-1",
    model: DEFAULT_IMAGE_ENDPOINT_GENERATE,
    kind: "GENERATE",
    prompt: "a cup",
    settings: {},
    parentAssetId: null,
    referenceAssetIds: [],
    referenceFileIds: [],
    status: "QUEUED",
    falRequestId: "fal-1",
    submitAttempts: 1,
    pollFailures: 0,
    cancelRequestedAt: null,
    createdAt: new Date(),
    asset: null,
    idempotencyKey: "key-abcdefgh",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getEnvMock.mockReturnValue({
    FAL_KEY: "k",
    BLOB_READ_WRITE_TOKEN: "shared-public-store-token",
    IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "studio-private-store-token",
  });
  jobUpdateManyMock.mockResolvedValue({ count: 1 });
  // `noteUnreachable` reads these back to decide whether the grace period has
  // run out, so the default stands for "sent a moment ago".
  jobUpdateMock.mockResolvedValue({ statusUnreachableSince: new Date() });
  requireProjectAccessForUserMock.mockResolvedValue({
    projectId: "project-1",
    workspaceId: "workspace-1",
    userId: "user-1",
  });
});

it("trusts a generating job's stored status for 30 s before a poll asks the provider", () => {
  // The owner's call (speed item 450); the PostgreSQL suite reads this value.
  expect(POLL_PROVIDER_READ_AFTER_MS).toBe(30_000);
});

describe("a reconcile that never reached the provider", () => {
  it("does not settle the job", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "socket hang up",
    });

    await reconcileJob(scope, "job-1");

    // The whole point: a transport blip used to write FAILED, after which
    // every later reconcile and the provider's own callback skipped the job,
    // and the only way forward was buying the image again.
    const statuses = jobUpdateManyMock.mock.calls.map(
      (call) => call[0].data?.status,
    );
    expect(statuses).not.toContain("FAILED");
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pollFailures: { increment: 1 } }),
      }),
    );
  });

  it("still settles terminally when the provider itself answers", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    fetchQueueStatusMock.mockResolvedValue({ kind: "not_found" });

    await reconcileJob(scope, "job-1");

    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});

describe("completion when the requester has lost access", () => {
  it("stores nothing and marks the job orphaned", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    requireProjectAccessForUserMock.mockRejectedValue(
      Object.assign(new Error("not found"), { status: 404 }),
    );

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    // No download, no blob write, no version — the three things that used to
    // happen for a user who had been removed from the organization.
    expect(downloadMediaMock).not.toHaveBeenCalled();
    expect(putMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "ORPHANED" }),
      }),
    );
  });

  it("checks the requester, not merely that the project exists", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    requireProjectAccessForUserMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    });
    downloadMediaMock.mockRejectedValue(new Error("stop here"));

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    expect(requireProjectAccessForUserMock).toHaveBeenCalledWith({
      projectId: "project-1",
      userId: "user-1",
    });
  });
});

describe("cancellation", () => {
  it("asks a paused month's pictures and films to stop, each once, even when the provider call fails", async () => {
    jobFindManyMock.mockResolvedValue([
      queuedJob({ id: "picture", falRequestId: "fal-1" }),
      queuedJob({ id: "film", falRequestId: "fal-2" }),
    ]);
    // Another pause already marked the film.
    jobUpdateManyMock
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    cancelQueuedMock.mockRejectedValue(new Error("fal down"));

    expect(await cancelCmoMonthJobs("project-1")).toBe(1);
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          OR: [
            { idempotencyKey: { startsWith: "cmo-media:" } },
            { idempotencyKey: { startsWith: "cmo-commercial:" } },
          ],
          falRequestId: { not: null },
          cancelRequestedAt: null,
        }),
      }),
    );
    const written = jobUpdateManyMock.mock.calls.map((call) => call[0].data);
    // Only the mark: the job ends CANCELED, uncharged, once fal says it is gone.
    expect(written.every((data) => !("status" in data))).toBe(true);
    expect(cancelQueuedMock).toHaveBeenCalledTimes(1);
    expect(cancelQueuedMock).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: "fal-1" }),
    );
  });

  it("records a request without ending the job", async () => {
    requireProjectAccessMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    });
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    cancelQueuedMock.mockResolvedValue("accepted");

    const prisma = (await import("@/lib/db/prisma")).default as unknown as {
      projectImageJob: { findFirst: ReturnType<typeof vi.fn> };
    };
    prisma.projectImageJob.findFirst = vi.fn().mockResolvedValue(queuedJob());

    const result = await requestCancel({
      scope,
      jobId: "job-1",
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    });

    expect(result.accepted).toBe(true);
    const written = jobUpdateManyMock.mock.calls.map((call) => call[0].data);
    // fal may accept a cancellation and finish anyway. Writing CANCELED here
    // discarded images that had already been paid for.
    expect(written.some((data) => data.status === "CANCELED")).toBe(false);
    expect(written.some((data) => data.cancelRequestedAt instanceof Date)).toBe(
      true,
    );
  });

  it("keeps an image that arrives after the cancellation request", async () => {
    jobFindUniqueMock.mockResolvedValue(
      queuedJob({ cancelRequestedAt: new Date() }),
    );
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({
      kind: "media",
      media: [{ url: "https://v3b.fal.media/files/a.png" }],
    });
    requireProjectAccessForUserMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    });
    downloadMediaMock.mockRejectedValue(new Error("stop after the decision"));
    const deferred = expectCoreLog("warn", "Deferred settling an image job");

    await reconcileJob(scope, "job-1");

    // Reaching the download at all is the assertion: the job was not treated
    // as over because somebody asked for it to stop.
    expect(downloadMediaMock).toHaveBeenCalled();
    expect(deferred[0]?.event).toMatchObject({
      imageJobs: [{ id: "job-1", reason: "download_unreachable" }],
    });
  });
});

describe("a download that fails after the provider produced the image", () => {
  it("keeps the job recoverable rather than failing it", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    requireProjectAccessForUserMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
    });
    downloadMediaMock.mockRejectedValue(new Error("connection reset"));
    jobUpdateMock.mockResolvedValue({ statusUnreachableSince: new Date() });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    // The image exists and has been paid for. Marking the job FAILED here
    // offered the person a "free-looking" retry that buys a second one.
    const statuses = jobUpdateManyMock.mock.calls.map(
      (call) => call[0].data?.status,
    );
    expect(statuses).not.toContain("FAILED");
    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ pollFailures: { increment: 1 } }),
      }),
    );
  });
});

describe("the unreachable grace period", () => {
  it("is measured in elapsed time, not attempts", async () => {
    // A count is not a duration. The browser polls every three seconds and
    // several readers can poll at once, so a twelve-attempt budget could be
    // spent inside a minute and discard a request already paid for.
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "socket hang up",
    });
    // Forty failures, but the outage only began a minute ago.
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: new Date(Date.now() - 60_000),
    });

    await reconcileJob(scope, "job-1");

    const written = jobUpdateManyMock.mock.calls.map((call) => call[0].data);
    expect(written.some((data) => data.status === "FAILED")).toBe(false);
    expect(written.some((data) => data.status === "SUBMISSION_UNCERTAIN")).toBe(
      false,
    );
  });

  it("gives up only after hours, and says the request may have been charged", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    fetchQueueStatusMock.mockResolvedValue({
      kind: "unreachable",
      message: "socket hang up",
    });
    // The outage itself has now run for seven hours.
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: new Date(Date.now() - 7 * 60 * 60 * 1000),
    });

    await reconcileJob(scope, "job-1");

    const written = jobUpdateManyMock.mock.calls.map((call) => call[0].data);
    // Never FAILED: FAILED advertises a free retry, and this request was sent.
    expect(written.some((data) => data.status === "FAILED")).toBe(false);
    expect(written.some((data) => data.status === "SUBMISSION_UNCERTAIN")).toBe(
      true,
    );
  });
});

describe("an access check that cannot answer", () => {
  it("does not discard a completed image", async () => {
    jobFindUniqueMock.mockResolvedValue(queuedJob());
    // A dropped connection, not a refusal.
    requireProjectAccessForUserMock.mockRejectedValue(
      Object.assign(new Error("P1001: cannot reach database"), {
        code: "P1001",
      }),
    );
    jobUpdateMock.mockResolvedValue({ statusUnreachableSince: new Date() });

    await settleWithMedia(scope, "job-1", "https://v3b.fal.media/files/a.png");

    const written = jobUpdateManyMock.mock.calls.map((call) => call[0].data);
    expect(written.some((data) => data.status === "ORPHANED")).toBe(false);
    expect(downloadMediaMock).not.toHaveBeenCalled();
    // Left live so a later reconcile can finish it.
    expect(jobUpdateMock).toHaveBeenCalled();
  });
});

describe("a cancellation the provider has since forgotten", () => {
  it("settles as cancelled on the ordinary path, not as a failure", async () => {
    jobFindUniqueMock.mockResolvedValue(
      queuedJob({ cancelRequestedAt: new Date() }),
    );
    fetchQueueStatusMock.mockResolvedValue({ kind: "not_found" });

    await reconcileJob(scope, "job-1");

    const written = jobUpdateManyMock.mock.calls.map((call) => call[0].data);
    expect(written.some((data) => data.status === "CANCELED")).toBe(true);
    expect(written.some((data) => data.status === "FAILED")).toBe(false);
  });
});

describe("a reservation whose process died before it claimed submission", () => {
  it("is finished rather than left holding the project's concurrency", async () => {
    const created = new Date(Date.now() - 120_000);
    jobFindManyMock.mockResolvedValue([
      {
        id: "job-9",
        createdAt: created,
        projectId: "project-1",
        requestedByUserId: "user-1",
      },
    ]);
    requireProjectAccessForUserMock.mockResolvedValue({
      projectId: "project-1",
      workspaceId: "workspace-1",
      userId: "user-1",
      organizationId: null,
    });
    jobUpdateManyMock.mockResolvedValue({ count: 1 });
    jobFindUniqueOrThrowMock.mockResolvedValue(
      queuedJob({ id: "job-9", status: "SUBMITTING", falRequestId: null }),
    );
    submitToQueueMock.mockResolvedValue({ kind: "queued", requestId: "fal-9" });
    jobUpdateMock.mockResolvedValue({});

    const result = await recoverUnclaimedReservations();

    // `submitAttempts: 0` is the proof it never reached fal, so sending it now
    // cannot be a second charge.
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "PENDING",
          submitAttempts: 0,
        }),
      }),
    );
    expect(submitToQueueMock).toHaveBeenCalledOnce();
    expect(result.submitted).toBe(1);
  });

  it("does not send one whose requester has lost access", async () => {
    // Recovery buys an image, so it needs the permission the original request
    // needed — and it runs minutes later with no request context.
    jobFindManyMock.mockResolvedValue([
      {
        id: "job-11",
        createdAt: new Date(Date.now() - 120_000),
        projectId: "project-1",
        requestedByUserId: "removed-user",
      },
    ]);
    requireProjectAccessForUserMock.mockRejectedValue(
      Object.assign(new Error("not found"), { status: 404 }),
    );
    jobUpdateManyMock.mockResolvedValue({ count: 1 });

    const result = await recoverUnclaimedReservations();

    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(result.denied).toBe(1);
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "ORPHANED" }),
      }),
    );
  });

  it("leaves one alone when the access check itself is unavailable", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not check access before recovering an image reservation",
      ["The project access check failed without an answer"],
    );
    jobFindManyMock.mockResolvedValue([
      {
        id: "job-12",
        createdAt: new Date(Date.now() - 120_000),
        projectId: "project-1",
        requestedByUserId: "user-1",
      },
    ]);
    requireProjectAccessForUserMock.mockRejectedValue(
      new Error("connection pool timeout"),
    );

    const result = await recoverUnclaimedReservations();

    // Neither sent nor discarded: not being able to ask is not a refusal.
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(result.denied).toBe(0);
    expect(result.abandoned).toBe(0);
    expect(warnings[0]?.event).toMatchObject({
      operation: "image_job_recovery",
      imageJobs: [{ id: "job-12", failure: { errorName: "Error" } }],
    });
    // The failure sits on the job's own entry, not as a separate cause.
    expect(warnings[0]?.cause).toBeUndefined();
  });

  it("only looks at the project it was asked about", async () => {
    jobFindManyMock.mockResolvedValue([]);
    await recoverUnclaimedReservations({ projectId: "project-1" });
    expect(jobFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ projectId: "project-1" }),
      }),
    );
  });

  it("releases one nobody is waiting for any more", async () => {
    const ancient = new Date(Date.now() - 60 * 60_000);
    jobFindManyMock.mockResolvedValue([
      {
        id: "job-10",
        createdAt: ancient,
        projectId: "project-1",
        requestedByUserId: "user-1",
      },
    ]);
    jobUpdateManyMock.mockResolvedValue({ count: 1 });

    const result = await recoverUnclaimedReservations();

    expect(result.abandoned).toBe(1);
    expect(submitToQueueMock).not.toHaveBeenCalled();
    expect(jobUpdateManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "FAILED" }),
      }),
    );
  });
});

describe("several failing jobs in one request", () => {
  /** Runs `work` inside a request, so every warning lands on its one event. */
  async function inRequest(work: () => Promise<unknown>) {
    const app = new Hono();
    app.use(coreEvlogMiddleware());
    app.get("/projects/:id/images", async (c) => {
      await work();
      return c.json({ ok: true });
    });
    await app.request("http://localhost/projects/project-1/images");
  }

  function prismaError(code: string) {
    return Object.assign(new Error(`row ${code} failed`), {
      name: "PrismaClientKnownRequestError",
      code,
    });
  }

  function reservation(id: string) {
    return {
      id,
      createdAt: new Date(Date.now() - 120_000),
      projectId: "project-1",
      requestedByUserId: "user-1",
    };
  }

  it("cuts one waiting video shape beside a full set of provider jobs", async () => {
    const prisma = (await import("@/lib/db/prisma")).default;
    prisma.projectImageJob.findFirst = vi
      .fn()
      .mockResolvedValueOnce({ id: "shape-1" })
      .mockResolvedValue(null);
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "job-a" },
        { id: "job-b" },
        { id: "job-c" },
      ]);
    jobFindUniqueMock.mockResolvedValue(null);

    await inRequest(() => reconcileProjectJobs(scope, "project-1"));

    expect(prisma.projectImageJob.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          projectId: "project-1",
          falRequestId: null,
          idempotencyKey: { startsWith: "video-shape:" },
        }),
      }),
    );
    // Read ahead for the provider status, then again to settle each in turn.
    expect(jobFindUniqueMock.mock.calls.map(([args]) => args.where.id)).toEqual(
      [
        "job-a",
        "job-b",
        "job-c",
        "shape-1",
        "job-a",
        "job-b",
        "job-c",
        "shape-1",
      ],
    );
  });

  it("reads a poll's provider statuses side by side, then settles one job at a time", async () => {
    const prisma = (await import("@/lib/db/prisma")).default;
    prisma.projectImageJob.findFirst = vi.fn().mockResolvedValue(null);
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "job-a" },
        { id: "job-b" },
        { id: "job-c" },
      ]);
    jobFindUniqueMock.mockImplementation(
      async ({ where }: { where: { id: string } }) =>
        queuedJob({ id: where.id, falRequestId: `fal-${where.id}` }),
    );
    const statuses = Promise.withResolvers<{ kind: "in_progress" }>();
    fetchQueueStatusMock.mockReturnValue(statuses.promise);

    const poll = inRequest(() => reconcileProjectJobs(scope, "project-1"));
    try {
      // In sequence only job-a's read would have started.
      await vi.waitFor(() =>
        expect(fetchQueueStatusMock).toHaveBeenCalledTimes(3),
      );
    } finally {
      statuses.resolve({ kind: "in_progress" });
      await poll;
    }
    // Settlement reuses the reads rather than asking again.
    expect(fetchQueueStatusMock).toHaveBeenCalledTimes(3);
    expect(
      fetchQueueStatusMock.mock.calls.map(([args]) => args.requestId),
    ).toEqual(["fal-job-a", "fal-job-b", "fal-job-c"]);
  });

  it("keeps each job's id and failure when a poll fails to reconcile two", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not reconcile an image job",
      2,
    );
    // No shape of a delivered video waits (a test above swaps findFirst).
    const prisma = (await import("@/lib/db/prisma")).default;
    prisma.projectImageJob.findFirst = vi.fn().mockResolvedValue(null);
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: "job-a", idempotencyKey: "key-a" },
        { id: "job-b", idempotencyKey: "key-b" },
      ]);
    jobFindUniqueMock.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.reject(prismaError(where.id === "job-a" ? "P2024" : "P2034")),
    );

    await inRequest(() => reconcileProjectJobs(scope, "project-1"));

    expect(warnings[1]?.event.imageJobs).toEqual([
      {
        id: "job-a",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P2024" },
      },
      {
        id: "job-b",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P2034" },
      },
    ]);
  });

  it("keeps each job's id when the access check is unavailable for two", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not check access before recovering an image reservation",
      2,
    );
    jobFindManyMock.mockResolvedValue([
      reservation("job-c"),
      reservation("job-d"),
    ]);
    requireProjectAccessForUserMock.mockRejectedValue(
      new Error("connection pool timeout"),
    );

    await inRequest(() => recoverUnclaimedReservations());

    expect(warnings[1]?.event.imageJobs).toEqual([
      { id: "job-c", failure: { errorName: "Error" } },
      { id: "job-d", failure: { errorName: "Error" } },
    ]);
  });

  it("keeps each access failure with its own job, around an unrelated warning", async () => {
    const access = expectCoreLog(
      "warn",
      "Could not check access before recovering an image reservation",
      2,
    );
    const sends = expectCoreLog(
      "warn",
      "Could not send a recovered image reservation",
    );
    jobFindManyMock.mockResolvedValue([
      { ...reservation("job-g"), requestedByUserId: "user-g" },
      { ...reservation("job-h"), requestedByUserId: "user-h" },
      { ...reservation("job-i"), requestedByUserId: "user-i" },
    ]);
    requireProjectAccessForUserMock.mockImplementation(
      ({ userId }: { userId: string }) =>
        userId === "user-h"
          ? Promise.resolve({
              projectId: "project-1",
              workspaceId: "workspace-1",
              userId,
              organizationId: null,
            })
          : Promise.reject(
              prismaError(userId === "user-g" ? "P1001" : "P2024"),
            ),
    );
    jobFindUniqueOrThrowMock.mockRejectedValue(prismaError("P2025"));

    await inRequest(() => recoverUnclaimedReservations());

    expect(sends).toHaveLength(1);
    expect(access.map((warning) => warning.cause)).toEqual([
      undefined,
      undefined,
    ]);
    expect(access[1]?.event.imageJobs).toEqual([
      {
        id: "job-g",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P1001" },
      },
      {
        id: "job-h",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P2025" },
      },
      {
        id: "job-i",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P2024" },
      },
    ]);
  });

  it("keeps each job's id and failure when two recovered sends fail", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not send a recovered image reservation",
      2,
    );
    jobFindManyMock.mockResolvedValue([
      reservation("job-e"),
      reservation("job-f"),
    ]);
    jobFindUniqueOrThrowMock.mockImplementation(
      ({ where }: { where: { id: string } }) =>
        Promise.reject(prismaError(where.id === "job-e" ? "P2025" : "P2028")),
    );

    await inRequest(() => recoverUnclaimedReservations());

    expect(warnings[1]?.event.imageJobs).toEqual([
      {
        id: "job-e",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P2025" },
      },
      {
        id: "job-f",
        failure: { errorName: "PrismaClientKnownRequestError", code: "P2028" },
      },
    ]);
  });

  it("notes result unreachable when fal reports status completed but result returns pending", async () => {
    jobFindUniqueMock.mockResolvedValue({
      id: "job-completed-pending",
      kind: "TALKING_VIDEO",
      status: "RUNNING",
      model: "heygen/avatar-6/turbo/image-to-video",
      projectId: "project-1",
      workspaceId: "workspace-1",
      requestedByUserId: "user-1",
      falRequestId: "fal-missing-result",
      idempotencyKey: "key-missing-result",
      pendingMediaUrl: null,
      settings: {},
      createdAt: new Date("2026-12-14T10:00:00Z"),
    });
    fetchQueueStatusMock.mockResolvedValue({ kind: "completed" });
    fetchQueueResultMock.mockResolvedValue({ kind: "pending" });
    jobUpdateMock.mockResolvedValue({
      statusUnreachableSince: null,
      resultUnreachableSince: null,
      authUnreachableSince: null,
    });

    await reconcileJob(scope, "job-completed-pending");

    expect(jobUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "job-completed-pending" },
        data: expect.objectContaining({
          unreachableSource: "result",
          lastPollError: "fal reported completed before result was available",
        }),
      }),
    );
  });

  it("orders reconcileProjectJobs least-recently polled first so slow jobs do not starve newer ones", async () => {
    const prisma = (await import("@/lib/db/prisma")).default;
    prisma.projectImageJob.findFirst = vi.fn().mockResolvedValue(null);
    jobFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([]);

    await inRequest(() => reconcileProjectJobs(scope, "project-1"));

    expect(jobFindManyMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        orderBy: [
          { polledAt: { sort: "asc", nulls: "first" } },
          { createdAt: "asc" },
        ],
      }),
    );
  });
});
