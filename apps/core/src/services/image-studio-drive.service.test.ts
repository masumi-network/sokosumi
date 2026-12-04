import { PrismaRaw } from "@sokosumi/database/client";
import { BlobError, BlobServiceNotAvailable } from "@vercel/blob";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  assetFindFirst: vi.fn(),
  fileFindUnique: vi.fn(),
  readBytes: vi.fn(),
  reserve: vi.fn(),
  activate: vi.fn(),
  put: vi.fn(),
  get: vi.fn(),
  nudge: vi.fn(),
  taskFindMany: vi.fn(),
  taskUpdate: vi.fn(),
  eventCreate: vi.fn(),
  queryRaw: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectImageAsset: { findFirst: mocks.assetFindFirst },
    fileResource: { findUnique: mocks.fileFindUnique },
    task: { findMany: mocks.taskFindMany, update: mocks.taskUpdate },
    adEvent: { create: mocks.eventCreate },
    $queryRaw: mocks.queryRaw,
  },
}));
vi.mock("@/services/image-studio-assets.service", () => ({
  readAssetBytes: mocks.readBytes,
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: mocks.reserve,
  activateDriveUploadResource: mocks.activate,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: mocks.nudge,
}));
vi.mock("@vercel/blob", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@vercel/blob")>()),
  put: mocks.put,
  get: mocks.get,
}));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      BLOB_READ_WRITE_TOKEN: "t",
      IMAGE_STUDIO_BLOB_READ_WRITE_TOKEN: "private-studio-token",
    }),
  };
});

import {
  ensureStudioAssetDriveFile,
  moveLegacyStudioFolderTasks,
  publishStudioAssetToFiles,
  studioAssetFileName,
  studioVideoOfMedia,
} from "@/services/image-studio-drive.service";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

const INPUT = {
  projectId: "project-1",
  assetId: "asset-7",
  workspaceId: "workspace-1",
  organizationId: "org-1",
  userId: "user-1",
  prompt: "A purple robot logo",
  jobId: "01a0f430-aaaa-7000-8000-000000000001",
};

describe("ensureStudioAssetDriveFile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assetFindFirst.mockResolvedValue({
      blobPathname: "studio/asset-7.png",
      contentType: "image/png",
      prompt: INPUT.prompt,
      jobId: INPUT.jobId,
    });
    mocks.readBytes.mockResolvedValue(new Uint8Array([1, 2, 3]));
    mocks.reserve.mockResolvedValue({ resourceId: "file-9", versionId: "v" });
    mocks.activate.mockResolvedValue({ resourceId: "file-9" });
    mocks.put.mockResolvedValue({});
  });

  it("copies the image once into Content Studio", async () => {
    mocks.fileFindUnique.mockResolvedValue(null);

    await expect(ensureStudioAssetDriveFile(INPUT)).resolves.toEqual({
      id: "file-9",
      name: "a-purple-robot-logo-00000001.png",
      pathname:
        "drive/organizations/org-1/Content Studio/a-purple-robot-logo-00000001.png",
      mimeType: "image/png",
      size: 3,
    });
    expect(mocks.assetFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          NOT: {
            hiddenAt: { not: null },
            model: "fal-ai/recraft/v4.1/text-to-vector",
            job: { letteringQuoteCents: { not: null } },
          },
        }),
      }),
    );
    expect(mocks.put).toHaveBeenCalledWith(
      "drive/organizations/org-1/Content Studio/a-purple-robot-logo-00000001.png",
      expect.any(Buffer),
      expect.objectContaining({ access: "public", addRandomSuffix: false }),
    );
    expect(mocks.nudge).toHaveBeenCalled();
  });

  it("hands back the existing copy instead of writing another", async () => {
    mocks.fileFindUnique.mockResolvedValue({
      id: "file-9",
      lifecycle: "ACTIVE",
      tombstonedAt: null,
      mimeType: "image/png",
      sizeBytes: 3,
    });

    await expect(ensureStudioAssetDriveFile(INPUT)).resolves.toMatchObject({
      id: "file-9",
      pathname:
        "drive/organizations/org-1/Content Studio/a-purple-robot-logo-00000001.png",
    });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.readBytes).not.toHaveBeenCalled();
  });

  it("returns nothing when the version is gone", async () => {
    mocks.assetFindFirst.mockResolvedValue(null);
    await expect(ensureStudioAssetDriveFile(INPUT)).resolves.toBeNull();
    expect(mocks.put).not.toHaveBeenCalled();
  });
});

describe("publishStudioAssetToFiles", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.activate.mockResolvedValue({ resourceId: "file-9" });
    mocks.put.mockResolvedValue({ url: "https://blob/x.png" });
  });

  it.each([undefined, "read 503", "upload 503", "disturbed stream"] as const)(
    "streams the committed Studio object to Drive after %s",
    async (failure) => {
      const bytes = new Uint8Array([1, 2, 3]);
      function openStream() {
        return new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        });
      }
      const studioBlobPathname = "projects/project-1/image-studio/job-1-abcdef";
      if (failure === "read 503") {
        mocks.get.mockRejectedValueOnce(
          new BlobError("Failed to fetch blob: 503 Service Unavailable"),
        );
      } else if (failure) {
        mocks.get.mockResolvedValueOnce({
          statusCode: 200,
          stream: openStream(),
        });
        mocks.put.mockImplementationOnce(
          async (_path, body: ReadableStream<Uint8Array>) => {
            await new Response(body).arrayBuffer();
            throw failure === "upload 503"
              ? new BlobServiceNotAvailable()
              : new TypeError(
                  "Response body object should not be disturbed or locked",
                );
          },
        );
      }
      const stream = openStream();
      mocks.get.mockResolvedValueOnce({ statusCode: 200, stream });
      mocks.put.mockImplementationOnce(
        async (_path, body: ReadableStream<Uint8Array>) => {
          expect(body).toBe(stream);
          expect(
            new Uint8Array(await new Response(body).arrayBuffer()),
          ).toEqual(bytes);
          return { url: "https://blob/x.png" };
        },
      );

      await publishStudioAssetToFiles({
        ...INPUT,
        studioBlobPathname,
        sizeBytes: bytes.byteLength,
        contentType: "image/png",
      });

      expect(mocks.get).toHaveBeenCalledWith(
        studioBlobPathname,
        expect.objectContaining({
          access: "private",
          token: "private-studio-token",
        }),
      );
      expect(mocks.get).toHaveBeenCalledTimes(failure ? 2 : 1);
      expect(mocks.put).toHaveBeenCalledTimes(
        failure && failure !== "read 503" ? 2 : 1,
      );
      expect(mocks.put).toHaveBeenLastCalledWith(
        "drive/organizations/org-1/Content Studio/a-purple-robot-logo-00000001.png",
        stream,
        expect.objectContaining({ access: "public", addRandomSuffix: false }),
      );
      expect(mocks.reserve).toHaveBeenCalledWith(
        expect.objectContaining({ sizeBytes: 3 }),
      );
      expect(mocks.activate).toHaveBeenCalledWith(
        expect.objectContaining({ sizeBytes: 3 }),
      );
      expect(mocks.reserve).toHaveBeenCalledTimes(1);
      expect(mocks.activate).toHaveBeenCalledTimes(1);
    },
  );

  it("saves a new image in the Content Studio folder, not a Task", async () => {
    await publishStudioAssetToFiles({
      assetId: INPUT.assetId,
      jobId: INPUT.jobId,
      workspaceId: INPUT.workspaceId,
      organizationId: INPUT.organizationId,
      userId: INPUT.userId,
      prompt: INPUT.prompt,
      bytes: new Uint8Array([1]),
      contentType: "image/png",
    });
    expect(mocks.put.mock.calls[0][0]).toContain(
      "/Content Studio/a-purple-robot-logo-00000001.png",
    );
    expect(mocks.reserve.mock.calls[0][0].key).toMatchObject({
      workspaceId: "workspace-1",
      scope: "organization",
      ownerId: "org-1",
    });
    expect(mocks.eventCreate).toHaveBeenCalledWith({
      data: {
        workspaceId: INPUT.workspaceId,
        assetId: INPUT.assetId,
        userId: INPUT.userId,
        type: "copied_to_files",
        meta: {
          pathname:
            "drive/organizations/org-1/Content Studio/a-purple-robot-logo-00000001.png",
        },
      },
    });
  });

  it("does not record a copy when the file could not be activated", async () => {
    mocks.activate.mockResolvedValueOnce(null);
    await publishStudioAssetToFiles({
      ...INPUT,
      bytes: new Uint8Array([1]),
      contentType: "image/png",
    });
    expect(mocks.eventCreate).not.toHaveBeenCalled();
  });

  it("keeps the copy when recording the signal fails", async () => {
    mocks.eventCreate.mockRejectedValueOnce(
      new Error("event store unavailable"),
    );
    await expect(
      publishStudioAssetToFiles({
        ...INPUT,
        bytes: new Uint8Array([1]),
        contentType: "image/png",
      }),
    ).resolves.toBeUndefined();
    expect(mocks.activate).toHaveBeenCalled();
  });

  it("never fails settlement when Files is unavailable", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not add a generated image to Files",
      ["Writing the image into the Content Studio folder failed"],
    );
    // The file name comes from the prompt, and an error can quote it.
    mocks.reserve.mockRejectedValue(
      new Error("down: a-SECRET-PROMPT-SENTINEL-3f2a9c1d.png"),
    );
    await expect(
      publishStudioAssetToFiles({
        assetId: INPUT.assetId,
        jobId: INPUT.jobId,
        workspaceId: INPUT.workspaceId,
        organizationId: null,
        userId: INPUT.userId,
        prompt: "x",
        bytes: new Uint8Array([1]),
        contentType: "image/png",
      }),
    ).resolves.toBeUndefined();
    expect(warnings[0]?.event).toMatchObject({
      operation: "image_job_settle",
      imageJobs: [{ failure: { errorName: "Error" } }],
    });
    expect(warnings[0]?.cause).toBeUndefined();
    expect(JSON.stringify(coreLogEvents())).not.toContain(
      "SECRET-PROMPT-SENTINEL",
    );
  });
});

describe("studioAssetFileName", () => {
  it("slugs the prompt and keeps the job id so names never collide", () => {
    expect(
      studioAssetFileName(
        "A red fox, in the snow!",
        "3f2a9c1d-0000",
        "image/jpeg",
      ),
    ).toBe("a-red-fox-in-the-snow-9c1d0000.jpg");
  });

  it("tells apart two jobs made in the same minute from one prompt", () => {
    // A time-ordered id starts with its clock: the slides of one carousel
    // shared it and became one file.
    expect(
      studioAssetFileName(
        "Slide",
        "01a1b39b-0000-7000-8000-00000000000a",
        "image/jpeg",
      ),
    ).not.toBe(
      studioAssetFileName(
        "Slide",
        "01a1b39b-0000-7000-8000-00000000000b",
        "image/jpeg",
      ),
    );
  });

  it("falls back to a plain name and png for an empty prompt or odd type", () => {
    expect(studioAssetFileName("!!!", "abcdef12-0", "image/x-weird")).toBe(
      "image-bcdef120.png",
    );
  });
});

describe("moveLegacyStudioFolderTasks", () => {
  const folderTask = {
    id: "task-1",
    workspaceId: "workspace-1",
    organizationId: "org-1",
    ownerId: "user-1",
    creatorUserId: "user-1",
    files: [
      {
        name: "a-fox-3f2a9c1d.png",
        fileUrl: "https://blob/task/a-fox.png",
        mimeType: "image/png",
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.reserve.mockResolvedValue({ resourceId: "file-9", versionId: "v" });
    mocks.activate.mockResolvedValue({ resourceId: "file-9" });
    mocks.put.mockResolvedValue({ url: "https://blob/x.png" });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2]))),
    );
  });

  it("copies each file into Content Studio, then archives the Task", async () => {
    mocks.taskFindMany.mockResolvedValueOnce([folderTask]);
    expect(await moveLegacyStudioFolderTasks(5)).toEqual({
      moved: 1,
      failed: 0,
    });
    expect(mocks.put.mock.calls[0][0]).toContain(
      "/Content Studio/a-fox-3f2a9c1d.png",
    );
    expect(mocks.taskUpdate).toHaveBeenCalledWith({
      where: { id: "task-1" },
      data: { archivedAt: expect.any(Date) },
    });
  });

  it("keeps the Task when a file cannot be copied", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not move an old studio folder Task to Files",
      ["Copying its files into the Content Studio folder failed"],
    );
    mocks.taskFindMany.mockResolvedValueOnce([folderTask]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 500 })),
    );
    expect(await moveLegacyStudioFolderTasks(5)).toEqual({
      moved: 0,
      failed: 1,
    });
    expect(mocks.taskUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: { archivedAt: expect.any(Date) } }),
    );
    expect(warnings[0]?.event).toMatchObject({
      operation: "image_studio_legacy_folder_move",
      tasks: [{ id: "task-1", failure: expect.any(Object) }],
    });
  });

  it("stops looking once no folder Task is left", async () => {
    mocks.taskFindMany.mockResolvedValueOnce([]);
    await moveLegacyStudioFolderTasks(5);
    await moveLegacyStudioFolderTasks(5);
    expect(mocks.taskFindMany).toHaveBeenCalledTimes(1);
  });
});

describe("studioVideoOfMedia", () => {
  const video = {
    pathname: "workspace/Content Studio/booking-link-9cc6c00f.mp4",
    name: "booking-link-9cc6c00f.mp4",
    kind: "video",
  };

  it("asks the database only for studio videos, by their job suffix", async () => {
    mocks.queryRaw.mockResolvedValueOnce([
      { talking: true, vertical: true, seconds: 22 },
    ]);
    await expect(studioVideoOfMedia("project-1", [video])).resolves.toEqual({
      talking: true,
      reel: true,
    });
    const [strings, ...values] = mocks.queryRaw.mock.calls[0];
    const query = PrismaRaw.sql(strings, ...values);
    expect(query.sql).toContain('from "public"."project_image_job" job');
    expect(query.values).toEqual(["project-1", ["9cc6c00f"]]);

    mocks.queryRaw.mockClear();
    await expect(
      studioVideoOfMedia("project-1", [
        { ...video, kind: "image" },
        { ...video, pathname: "workspace/Uploads/booking-link-9cc6c00f.mp4" },
      ]),
    ).resolves.toEqual({ talking: false, reel: false });
    expect(mocks.queryRaw).not.toHaveBeenCalled();
  });

  it.each([
    ["a wide video", { talking: false, vertical: false, seconds: 10 }],
    [
      "one longer than a Reel",
      { talking: false, vertical: true, seconds: 120 },
    ],
    ["one shorter than a Reel", { talking: false, vertical: true, seconds: 2 }],
    [
      "one of unknown length",
      { talking: false, vertical: true, seconds: null },
    ],
  ])("does not call %s a Reel", async (_name, row) => {
    mocks.queryRaw.mockResolvedValueOnce([row]);
    await expect(studioVideoOfMedia("project-1", [video])).resolves.toEqual({
      talking: false,
      reel: false,
    });
  });
});
