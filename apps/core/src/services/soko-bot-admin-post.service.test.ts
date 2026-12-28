import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, drive, grant, catalog } = vi.hoisted(() => ({
  db: { sokoBot: { findFirst: vi.fn() } },
  drive: {
    driveExists: vi.fn(),
    driveHead: vi.fn(),
    driveWriteStore: vi.fn(),
  },
  grant: vi.fn(),
  catalog: {
    reserveDriveUploadResource: vi.fn(),
    activateDriveUploadResource: vi.fn(),
  },
}));

vi.mock("@/lib/db/prisma", () => ({ default: db }));
vi.mock("@/lib/drive-blob", () => drive);
vi.mock("@/lib/blob-upload-grant", () => ({ createBlobUploadGrant: grant }));
vi.mock("@/services/file-catalog.service", () => catalog);
vi.mock("@/lib/files/in-process-indexer", () => ({
  nudgeFileIndexing: vi.fn(),
}));

const { createAdminSokoBotUpload, finalizeAdminSokoBotUpload } = await import(
  "./soko-bot-admin-post.service"
);

describe("admin uploads into a Soko Bot's Drive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.sokoBot.findFirst.mockResolvedValue({
      id: "bot-1",
      userId: null,
      workspaceId: "ws-1",
      workspace: { organizationId: "org-1" },
    });
    drive.driveExists.mockResolvedValue(false);
    drive.driveWriteStore.mockResolvedValue({ access: "public", token: "t" });
    grant.mockImplementation(async (input: { pathname: string }) => ({
      uploadUrl: "https://blob.example/upload",
      pathname: input.pathname,
      access: "public",
      expiresAt: "2026-12-28T12:00:00.000Z",
    }));
  });

  it("mints the upload in the organization's Content Studio folder and reserves it", async () => {
    const session = await createAdminSokoBotUpload({
      sokoBotId: "bot-1",
      filename: "better.mp4",
      contentType: "application/octet-stream",
      size: 6_500_000,
    });
    expect(session).toMatchObject({
      pathname: expect.stringMatching(/Content Studio\/better\.mp4$/),
      headers: { "Content-Type": "video/mp4" },
    });
    expect(catalog.reserveDriveUploadResource).toHaveBeenCalledWith(
      expect.objectContaining({
        key: expect.objectContaining({
          workspaceId: "ws-1",
          scope: "organization",
          ownerId: "org-1",
        }),
        mimeType: "video/mp4",
      }),
    );
  });

  it("refuses a name already in the folder", async () => {
    drive.driveExists.mockResolvedValue(true);
    await expect(
      createAdminSokoBotUpload({
        sokoBotId: "bot-1",
        filename: "better.mp4",
        contentType: "video/mp4",
        size: 10,
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(grant).not.toHaveBeenCalled();
  });

  it("finalizes only a path in the bot's own folder", async () => {
    const own = (
      await createAdminSokoBotUpload({
        sokoBotId: "bot-1",
        filename: "better.mp4",
        contentType: "video/mp4",
        size: 10,
      })
    ).pathname;
    drive.driveHead.mockResolvedValue({ size: 10, contentType: "video/mp4" });
    catalog.activateDriveUploadResource.mockResolvedValue({
      resourceId: "file-1",
    });
    await expect(
      finalizeAdminSokoBotUpload({ sokoBotId: "bot-1", pathname: own }),
    ).resolves.toEqual({ resourceId: "file-1" });
    await expect(
      finalizeAdminSokoBotUpload({
        sokoBotId: "bot-1",
        pathname: own.replace("org-1", "org-2"),
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(catalog.activateDriveUploadResource).toHaveBeenCalledTimes(1);
  });
});
