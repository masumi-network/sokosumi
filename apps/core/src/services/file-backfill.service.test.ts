import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  findUniqueMock,
  updateManyMock,
  fileResourceFindManyMock,
  driveListMock,
  ensureEvidenceScopeMock,
} = vi.hoisted(() => ({
  findUniqueMock: vi.fn(),
  updateManyMock: vi.fn(),
  fileResourceFindManyMock: vi.fn(),
  driveListMock: vi.fn(),
  ensureEvidenceScopeMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({
  getEnv: () => ({ BLOB_READ_WRITE_TOKEN: "blob-token" }),
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    fileEvidenceScope: {
      findUnique: findUniqueMock,
      updateMany: updateManyMock,
    },
    fileResource: {
      findMany: fileResourceFindManyMock,
    },
  },
}));
vi.mock("@/lib/drive-blob", () => ({ driveList: driveListMock }));
vi.mock("@/lib/files/evidence-scope", () => ({
  ensureEvidenceScope: ensureEvidenceScopeMock,
}));
// The lease itself is covered in `drive-catalog-check.postgres.test.ts`.
vi.mock("@/services/drive-catalog-check.service", () => ({
  withDriveStoreLease: async (
    _key: unknown,
    work: (lease: { renew: () => Promise<boolean> }) => Promise<unknown>,
  ) => ({ held: true, result: await work({ renew: async () => true }) }),
  adoptUnderDriveStoreLease: vi.fn(),
  DriveStoreLeaseLostError: class DriveStoreLeaseLostError extends Error {},
}));

import {
  adoptDriveStoreIfPending,
  backfillDriveStore,
  clearBackfilledDriveStoreCacheForTests,
  isDriveStoreBackfillPending,
} from "@/services/file-backfill.service";
import { coreLogEvents, expectCoreLogWhys } from "@/test/core-log";

const FILENAME = "users/u-1/Q3-layoffs-confidential.pdf";
const SECRET = "sk_live_abc123";

beforeEach(() => {
  vi.clearAllMocks();
  clearBackfilledDriveStoreCacheForTests();
});

describe("adoptDriveStoreIfPending", () => {
  it("caches completed stores in-process so subsequent searches skip the lookup", async () => {
    findUniqueMock.mockResolvedValue({ backfilledAt: new Date() });

    await expect(
      isDriveStoreBackfillPending({
        workspaceId: "workspace-1",
        scope: "user",
        ownerId: "u-1",
      }),
    ).resolves.toBe(false);
    await expect(
      isDriveStoreBackfillPending({
        workspaceId: "workspace-1",
        scope: "user",
        ownerId: "u-1",
      }),
    ).resolves.toBe(false);

    expect(findUniqueMock).toHaveBeenCalledTimes(1);
  });

  it("logs a failed adoption without the file names or secrets its error quotes", async () => {
    const warnings = expectCoreLogWhys(
      "warn",
      "Could not adopt the Drive store; the read served what it had",
      ["Listing or recording the Drive store failed"],
    );
    // A Blob or database error can quote the pathname it was working on.
    findUniqueMock.mockRejectedValue(
      Object.assign(
        new Error(`Blob list failed for ${FILENAME} with token ${SECRET}`),
        { name: "PrismaClientUnknownRequestError" },
      ),
    );

    await expect(
      adoptDriveStoreIfPending({
        workspaceId: "workspace-1",
        scope: "user",
        ownerId: "u-1",
      }),
    ).resolves.toEqual({ ran: true, failed: true });

    expect(warnings[0]?.cause).toBeUndefined();
    expect(warnings[0]?.event).toMatchObject({
      operation: "files_drive_store_adoption",
      driveStore: { scope: "user" },
      failure: { errorName: "PrismaClientUnknownRequestError" },
    });
    const drained = JSON.stringify(coreLogEvents());
    expect(drained).not.toContain("Q3-layoffs-confidential");
    expect(drained).not.toContain("sk_live");
  });

  it("guards partial backfill cursor writes so a late visit cannot clear backfilledAt", async () => {
    findUniqueMock.mockResolvedValue({
      backfillCursor: null,
      backfilledAt: null,
    });
    fileResourceFindManyMock.mockResolvedValue([]);
    ensureEvidenceScopeMock.mockResolvedValue({ id: "scope-1" });
    updateManyMock.mockResolvedValue({ count: 0 });
    driveListMock.mockResolvedValue({
      blobs: [],
      hasMore: true,
      cursor: "next-cursor",
    });

    await expect(
      backfillDriveStore({
        workspaceId: "workspace-1",
        scope: "user",
        ownerId: "u-1",
      }),
    ).resolves.toEqual({ scanned: 0, adopted: 0, complete: false });

    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: "scope-1", backfilledAt: null },
      data: { backfillCursor: "next-cursor" },
    });
    expect(updateManyMock.mock.calls[0]?.[0]?.data).not.toHaveProperty(
      "backfilledAt",
    );
  });

  it("sets backfilledAt only when still null and caches completion", async () => {
    findUniqueMock.mockResolvedValue({
      backfillCursor: "prev-cursor",
      backfilledAt: null,
    });
    fileResourceFindManyMock.mockResolvedValue([]);
    ensureEvidenceScopeMock.mockResolvedValue({ id: "scope-1" });
    updateManyMock.mockResolvedValue({ count: 1 });
    driveListMock.mockResolvedValue({
      blobs: [],
      hasMore: false,
      cursor: undefined,
    });

    await expect(
      backfillDriveStore({
        workspaceId: "workspace-1",
        scope: "user",
        ownerId: "u-1",
      }),
    ).resolves.toEqual({ scanned: 0, adopted: 0, complete: true });

    expect(updateManyMock).toHaveBeenCalledWith({
      where: { id: "scope-1", backfilledAt: null },
      data: {
        backfillCursor: null,
        backfilledAt: expect.any(Date),
      },
    });

    // Completion is now cached in-process.
    findUniqueMock.mockClear();
    await expect(
      isDriveStoreBackfillPending({
        workspaceId: "workspace-1",
        scope: "user",
        ownerId: "u-1",
      }),
    ).resolves.toBe(false);
    expect(findUniqueMock).not.toHaveBeenCalled();
  });
});
