import { BlobPreconditionFailedError } from "@vercel/blob";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  drivePut: vi.fn(),
  reserve: vi.fn(),
  activate: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({ default: { $queryRaw: mocks.queryRaw } }));
vi.mock("@/lib/drive-blob", () => ({
  driveRead: vi.fn(),
  driveReadUrl: vi.fn(),
  drivePut: mocks.drivePut,
}));
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: vi.fn(),
}));
vi.mock("@/services/file-catalog.service", () => ({
  reserveDriveUploadResource: mocks.reserve,
  activateDriveUploadResource: mocks.activate,
}));

import { saveFileText } from "./file-content.service";

const input = {
  workspaceId: "ws",
  actor: { kind: "interactive" as const, userId: "u", organizationId: null },
  scope: "user" as const,
  ownerId: "u",
  resourceId: "r",
  ifMatch: 'W/"abc"',
  text: "# Hi",
  authorizeWrite: vi.fn(),
};

describe("saveFileText", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.queryRaw.mockResolvedValue([
      {
        resourceId: "r",
        displayName: "a.md",
        mimeType: "text/markdown",
        sizeBytes: 1,
        objectKey: "drive/users/u/a.md",
        contentRevision: 1,
      },
    ]);
  });

  it("writes with the caller's tag, unwrapped, and returns the new tag", async () => {
    mocks.drivePut.mockResolvedValue({ etag: '"new"' });
    const saved = await saveFileText(input);
    expect(mocks.drivePut).toHaveBeenCalledWith(
      "drive/users/u/a.md",
      "# Hi",
      expect.objectContaining({ ifMatch: "abc", allowOverwrite: true }),
    );
    expect(saved.entityTag).toBe('"new"');
    expect(mocks.reserve).toHaveBeenCalled();
  });

  it("answers 409 and records no version when storage says the file moved", async () => {
    mocks.drivePut.mockRejectedValue(new BlobPreconditionFailedError());
    await expect(saveFileText(input)).rejects.toMatchObject({ status: 409 });
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it("refuses a file that is not text", async () => {
    mocks.queryRaw.mockResolvedValue([
      {
        resourceId: "r",
        displayName: "a.png",
        mimeType: "image/png",
        sizeBytes: 1,
        objectKey: "k",
        contentRevision: 1,
      },
    ]);
    await expect(saveFileText(input)).rejects.toMatchObject({ status: 422 });
    expect(mocks.drivePut).not.toHaveBeenCalled();
  });
});
