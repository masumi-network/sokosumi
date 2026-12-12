import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { expectCoreLogWhys } from "@/test/core-log";
import {
  createChatRoomFileUploadLink,
  createOrganizationLogoUploadSession,
  createUserFileUploadSession,
  createVendorLogoUploadSession,
  deleteChatRoomFilesIfOwned,
  deleteCoworkerImageIfOwned,
  deleteOrganizationLogoIfOwned,
  deleteTaskFileIfOwned,
  deleteVendorLogoIfOwned,
  listUserUploads,
  uploadCoworkerImage,
  uploadOrganizationLogoBytes,
  uploadProfileImage,
  uploadProjectLogoBytes,
  uploadUserChatRoomFile,
} from "./blob";

function expectBlobStorageUnset(kind: string): void {
  const warnings = expectCoreLogWhys(
    "warn",
    "Skipped an image upload, because blob storage is not configured",
    ["BLOB_READ_WRITE_TOKEN is unset"],
  );
  onTestFinished(() => {
    expect(warnings[0]?.event).toMatchObject({ skippedUpload: { kind } });
  });
}

const {
  listMock,
  putMock,
  delMock,
  issueSignedTokenMock,
  presignUrlMock,
  getEnvMock,
  captureExceptionMock,
} = vi.hoisted(() => ({
  listMock: vi.fn(),
  putMock: vi.fn(),
  delMock: vi.fn(),
  issueSignedTokenMock: vi.fn(),
  presignUrlMock: vi.fn(),
  getEnvMock: vi.fn(() => ({})),
  captureExceptionMock: vi.fn(),
}));

vi.mock("@/config/env", () => ({
  getEnv: getEnvMock,
}));

vi.mock("@vercel/blob", () => ({
  put: putMock,
  list: listMock,
  del: delMock,
  issueSignedToken: issueSignedTokenMock,
  presignUrl: presignUrlMock,
}));

vi.mock("@sentry/node", () => ({
  captureException: captureExceptionMock,
}));

describe("createUserFileUploadSession", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("creates a scoped direct upload session for the user file path", async () => {
    issueSignedTokenMock.mockResolvedValue({
      delegationToken: "delegation",
      clientSigningToken: "signing",
      validUntil: Date.now() + 60_000,
    });
    presignUrlMock.mockResolvedValue({
      presignedUrl: "https://blob.example/upload?sig=1",
    });

    const result = await createUserFileUploadSession(
      "user_123",
      {
        filename: " ../my file(1).pdf ",
        contentType: "application/pdf",
        size: 2_048_000,
        maxSizeBytes: 262_144_000,
      },
      "token_123",
    );

    expect(issueSignedTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "token_123",
        pathname: "users/user_123/my_file1.pdf",
        operations: ["put"],
        allowedContentTypes: ["application/pdf"],
        maximumSizeInBytes: 2_048_000,
      }),
    );
    expect(result).toEqual({
      uploadUrl: "https://blob.example/upload?sig=1",
      access: "public",
      method: "PUT",
      headers: {
        "Content-Type": "application/pdf",
        "x-content-type": "application/pdf",
      },
      pathname: "users/user_123/my_file1.pdf",
      addRandomSuffix: true,
      maxSizeBytes: 262_144_000,
      expiresAt: expect.any(String),
    });
  });
});

describe("listUserUploads", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("lists uploads by user prefix and sorts newest first", async () => {
    listMock.mockResolvedValue({
      blobs: [
        {
          url: "https://blob.example/users/user_123/older.txt",
          downloadUrl: "https://blob.example/download/older.txt",
          pathname: "users/user_123/older.txt",
          size: 10,
          uploadedAt: new Date("2026-02-16T10:00:00.000Z"),
          etag: "etag-older",
        },
        {
          url: "https://blob.example/users/user_123/newer.txt",
          downloadUrl: "https://blob.example/download/newer.txt",
          pathname: "users/user_123/newer.txt",
          size: 20,
          uploadedAt: new Date("2026-02-16T12:00:00.000Z"),
          etag: "etag-newer",
        },
      ],
      hasMore: false,
      cursor: undefined,
    });

    const files = await listUserUploads("user_123", "token_123");

    expect(listMock).toHaveBeenCalledWith({
      prefix: "users/user_123/",
      token: "token_123",
    });
    expect(files).toEqual([
      {
        publicUrl: "https://blob.example/users/user_123/newer.txt",
        metadata: {
          pathname: "users/user_123/newer.txt",
          downloadUrl: "https://blob.example/download/newer.txt",
          size: 20,
          uploadedAt: "2026-02-16T12:00:00.000Z",
          etag: "etag-newer",
        },
      },
      {
        publicUrl: "https://blob.example/users/user_123/older.txt",
        metadata: {
          pathname: "users/user_123/older.txt",
          downloadUrl: "https://blob.example/download/older.txt",
          size: 10,
          uploadedAt: "2026-02-16T10:00:00.000Z",
          etag: "etag-older",
        },
      },
    ]);
  });

  it("paginates through all blob pages before sorting", async () => {
    listMock
      .mockResolvedValueOnce({
        blobs: [
          {
            url: "https://blob.example/users/user_123/oldest.txt",
            downloadUrl: "https://blob.example/download/oldest.txt",
            pathname: "users/user_123/oldest.txt",
            size: 10,
            uploadedAt: new Date("2026-02-16T09:00:00.000Z"),
            etag: "etag-oldest",
          },
        ],
        hasMore: true,
        cursor: "cursor-1",
      })
      .mockResolvedValueOnce({
        blobs: [
          {
            url: "https://blob.example/users/user_123/newest.txt",
            downloadUrl: "https://blob.example/download/newest.txt",
            pathname: "users/user_123/newest.txt",
            size: 30,
            uploadedAt: new Date("2026-02-16T13:00:00.000Z"),
            etag: "etag-newest",
          },
          {
            url: "https://blob.example/users/user_123/middle.txt",
            downloadUrl: "https://blob.example/download/middle.txt",
            pathname: "users/user_123/middle.txt",
            size: 20,
            uploadedAt: new Date("2026-02-16T11:00:00.000Z"),
            etag: "etag-middle",
          },
        ],
        hasMore: false,
        cursor: undefined,
      });

    const files = await listUserUploads("user_123", "token_123");

    expect(listMock).toHaveBeenNthCalledWith(1, {
      prefix: "users/user_123/",
      token: "token_123",
    });
    expect(listMock).toHaveBeenNthCalledWith(2, {
      prefix: "users/user_123/",
      token: "token_123",
      cursor: "cursor-1",
    });
    expect(files.map((file) => file.metadata.pathname)).toEqual([
      "users/user_123/newest.txt",
      "users/user_123/middle.txt",
      "users/user_123/oldest.txt",
    ]);
  });

  it("throws when blob pagination response is malformed", async () => {
    listMock.mockResolvedValue({
      blobs: [],
      hasMore: true,
      cursor: undefined,
    });

    await expect(listUserUploads("user_123", "token_123")).rejects.toThrow(
      "Blob list pagination is invalid: hasMore=true without cursor",
    );
  });
});

describe("uploadProfileImage", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("sends a canonical lowercase image contentType for case-variant data URIs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    putMock.mockResolvedValue({
      url: "https://blob.example/profile-hash.png",
    });

    const dataUrl = `Data:Image/PNG;Base64,${Buffer.from("hello").toString("base64")}`;
    const url = await uploadProfileImage(dataUrl);

    expect(url).toBe("https://blob.example/profile-hash.png");
    expect(putMock.mock.calls[0]?.[2]).toEqual(
      expect.objectContaining({ contentType: "image/png" }),
    );
  });
});

describe("uploadCoworkerImage", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("uploads under the coworker prefix with a random suffix", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    putMock.mockResolvedValue({
      url: "https://blob.example/coworkers/cow-1/image-logo-xyz.png",
    });

    const url = await uploadCoworkerImage({
      coworkerId: "cow-1",
      bytes: Buffer.from("png-bytes"),
      contentType: "image/png",
      filename: "logo.png",
    });

    expect(url).toBe("https://blob.example/coworkers/cow-1/image-logo-xyz.png");
    expect(putMock).toHaveBeenCalledWith(
      "coworkers/cow-1/image-logo.png",
      Buffer.from("png-bytes"),
      expect.objectContaining({
        access: "public",
        contentType: "image/png",
        token: "rw_token",
        addRandomSuffix: true,
      }),
    );
  });

  it("uses the content-type extension when the filename extension differs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    putMock.mockResolvedValue({
      url: "https://blob.example/coworkers/cow-1/image-logo-xyz.png",
    });

    await uploadCoworkerImage({
      coworkerId: "cow-1",
      bytes: Buffer.from("png-bytes"),
      contentType: "image/png",
      filename: "logo.jpg",
    });

    expect(putMock).toHaveBeenCalledWith(
      "coworkers/cow-1/image-logo.png",
      Buffer.from("png-bytes"),
      expect.objectContaining({ contentType: "image/png" }),
    );
  });

  it("returns null when blob storage is not configured", async () => {
    expectBlobStorageUnset("coworker_image");
    getEnvMock.mockReturnValue({});

    await expect(
      uploadCoworkerImage({
        coworkerId: "cow-1",
        bytes: Buffer.from("png-bytes"),
        contentType: "image/png",
        filename: "logo.png",
      }),
    ).resolves.toBeNull();
    expect(putMock).not.toHaveBeenCalled();
  });
});

describe("uploadUserChatRoomFile", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("stores the bytes as the member's chat attachment in that room", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "token" });
    putMock.mockResolvedValue({
      url: "https://store.public.blob.vercel-storage.com/users/user-1/chats/room-1/brief-x.pdf",
    });

    const url = await uploadUserChatRoomFile("user-1", "room-1", {
      filename: "brief.pdf",
      contentType: "application/pdf",
      bytes: Buffer.from("%PDF"),
    });

    expect(url).toBe(
      "https://store.public.blob.vercel-storage.com/users/user-1/chats/room-1/brief-x.pdf",
    );
    expect(putMock).toHaveBeenCalledWith(
      "users/user-1/chats/room-1/brief.pdf",
      Buffer.from("%PDF"),
      expect.objectContaining({
        access: "public",
        contentType: "application/pdf",
        token: "token",
        addRandomSuffix: true,
      }),
    );
  });

  it("throws when blob storage is not configured", async () => {
    getEnvMock.mockReturnValue({});

    await expect(
      uploadUserChatRoomFile("user-1", "room-1", {
        filename: "brief.pdf",
        contentType: "application/pdf",
        bytes: Buffer.from("%PDF"),
      }),
    ).rejects.toThrow("Blob storage is not configured");
    expect(putMock).not.toHaveBeenCalled();
  });
});

describe("deleteCoworkerImageIfOwned", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("deletes owned coworker image URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockResolvedValue(undefined);

    const url =
      "https://abc.public.blob.vercel-storage.com/coworkers/cow-1/image-logo-xyz.png";

    await deleteCoworkerImageIfOwned(url, "cow-1");

    expect(delMock).toHaveBeenCalledWith(url, { token: "rw_token" });
  });

  it("ignores foreign or invalid URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });

    await deleteCoworkerImageIfOwned("https://example.com/evil.png", "cow-1");
    await deleteCoworkerImageIfOwned(
      "https://abc.public.blob.vercel-storage.com/coworkers/other/image.png",
      "cow-1",
    );
    await deleteCoworkerImageIfOwned(
      "https://abc.public.blob.vercel-storage.com/orchestrators/cow-1/image.png",
      "cow-1",
    );
    await deleteCoworkerImageIfOwned(null, "cow-1");

    expect(delMock).not.toHaveBeenCalled();
  });

  it("captures delete failures without throwing", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockRejectedValue(new Error("blob delete failed"));

    const url =
      "https://abc.public.blob.vercel-storage.com/coworkers/cow-1/image-logo-xyz.png";

    await expect(
      deleteCoworkerImageIfOwned(url, "cow-1"),
    ).resolves.toBeUndefined();
    expect(captureExceptionMock).toHaveBeenCalled();
  });
});

describe("createOrganizationLogoUploadSession", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("creates a public logo grant under organizations/{orgId}/logos/", async () => {
    issueSignedTokenMock.mockResolvedValue({
      delegationToken: "delegation",
      clientSigningToken: "signing",
      validUntil: Date.now() + 60_000,
    });
    presignUrlMock.mockResolvedValue({
      presignedUrl: "https://blob.example/upload?sig=logo",
    });

    const result = await createOrganizationLogoUploadSession(
      "org_123",
      {
        filename: " Ops Logo (1).png ",
        contentType: "image/png",
        size: 12_000,
        maxSizeBytes: 2_097_152,
      },
      "token_123",
    );

    expect(issueSignedTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "token_123",
        pathname: "organizations/org_123/logos/Ops_Logo_1.png",
        operations: ["put"],
        allowedContentTypes: [
          "image/png",
          "image/jpeg",
          "image/webp",
          "image/gif",
          "image/svg+xml",
        ],
        maximumSizeInBytes: 12_000,
      }),
    );
    expect(result).toEqual({
      uploadUrl: "https://blob.example/upload?sig=logo",
      access: "public",
      method: "PUT",
      headers: {
        "Content-Type": "image/png",
        "x-content-type": "image/png",
      },
      pathname: "organizations/org_123/logos/Ops_Logo_1.png",
      addRandomSuffix: true,
      maxSizeBytes: 2_097_152,
      expiresAt: expect.any(String),
    });
  });
});

describe("uploadOrganizationLogoBytes", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("writes under organizations/{orgId}/logos/{sha256} and requires organizationId", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    putMock.mockResolvedValue({
      url: "https://blob.example/organizations/org_123/logos/hash",
    });

    const bytes = Buffer.from("logo-bytes");
    const crypto = await import("node:crypto");
    const expectedHash = crypto
      .createHash("sha256")
      .update(bytes)
      .digest("hex");

    const url = await uploadOrganizationLogoBytes({
      organizationId: "org_123",
      bytes,
      contentType: "image/png",
    });

    expect(url).toBe("https://blob.example/organizations/org_123/logos/hash");
    expect(putMock).toHaveBeenCalledWith(
      `organizations/org_123/logos/${expectedHash}`,
      bytes,
      expect.objectContaining({
        access: "public",
        contentType: "image/png",
        token: "rw_token",
        addRandomSuffix: false,
        allowOverwrite: true,
      }),
    );
  });

  it("returns null when blob storage is not configured", async () => {
    expectBlobStorageUnset("organization_logo");
    getEnvMock.mockReturnValue({});

    await expect(
      uploadOrganizationLogoBytes({
        organizationId: "org_123",
        bytes: Buffer.from("x"),
        contentType: "image/png",
      }),
    ).resolves.toBeNull();
    expect(putMock).not.toHaveBeenCalled();
  });
});

describe("uploadProjectLogoBytes", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("writes under projects/{projectId}/logos/{sha256}", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    putMock.mockResolvedValue({
      url: "https://blob.example/projects/project_123/logos/hash",
    });

    const bytes = Buffer.from("project-logo-bytes");
    const crypto = await import("node:crypto");
    const expectedHash = crypto
      .createHash("sha256")
      .update(bytes)
      .digest("hex");

    const url = await uploadProjectLogoBytes({
      projectId: "project_123",
      bytes,
      contentType: "image/png",
    });

    expect(url).toBe("https://blob.example/projects/project_123/logos/hash");
    expect(putMock).toHaveBeenCalledWith(
      `projects/project_123/logos/${expectedHash}`,
      bytes,
      expect.objectContaining({
        access: "public",
        contentType: "image/png",
        token: "rw_token",
        addRandomSuffix: false,
        allowOverwrite: true,
      }),
    );
  });
});

describe("deleteOrganizationLogoIfOwned", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("deletes owned organization logo URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockResolvedValue(undefined);

    const url =
      "https://abc.public.blob.vercel-storage.com/organizations/org_123/logos/logo-xyz.png";

    await deleteOrganizationLogoIfOwned(url, "org_123");

    expect(delMock).toHaveBeenCalledWith(url, { token: "rw_token" });
  });

  it("ignores foreign, legacy flat, and invalid URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });

    await deleteOrganizationLogoIfOwned(
      "https://example.com/evil.png",
      "org_123",
    );
    await deleteOrganizationLogoIfOwned(
      "https://abc.public.blob.vercel-storage.com/organization-logos/abcdef",
      "org_123",
    );
    await deleteOrganizationLogoIfOwned(
      "https://abc.public.blob.vercel-storage.com/organizations/other/logos/logo.png",
      "org_123",
    );
    await deleteOrganizationLogoIfOwned(null, "org_123");

    expect(delMock).not.toHaveBeenCalled();
  });

  it("captures delete failures without throwing", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockRejectedValue(new Error("blob delete failed"));

    const url =
      "https://abc.public.blob.vercel-storage.com/organizations/org_123/logos/logo-xyz.png";

    await expect(
      deleteOrganizationLogoIfOwned(url, "org_123"),
    ).resolves.toBeUndefined();
    expect(captureExceptionMock).toHaveBeenCalled();
  });
});

describe("createVendorLogoUploadSession", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("creates a public logo grant under vendors/{vendorId}/logos/", async () => {
    issueSignedTokenMock.mockResolvedValue({
      delegationToken: "delegation",
      clientSigningToken: "signing",
      validUntil: Date.now() + 60_000,
    });
    presignUrlMock.mockResolvedValue({
      presignedUrl: "https://blob.example/upload?sig=logo",
    });

    const result = await createVendorLogoUploadSession(
      "vendor_123",
      {
        filename: " Ops Logo (1).png ",
        contentType: "image/png",
        size: 12_000,
        maxSizeBytes: 2_097_152,
      },
      "token_123",
    );

    expect(issueSignedTokenMock).toHaveBeenCalledWith(
      expect.objectContaining({
        token: "token_123",
        pathname: "vendors/vendor_123/logos/Ops_Logo_1.png",
        operations: ["put"],
        allowedContentTypes: [
          "image/png",
          "image/jpeg",
          "image/webp",
          "image/gif",
          "image/svg+xml",
        ],
        maximumSizeInBytes: 12_000,
      }),
    );
    expect(result).toEqual({
      uploadUrl: "https://blob.example/upload?sig=logo",
      access: "public",
      method: "PUT",
      headers: {
        "Content-Type": "image/png",
        "x-content-type": "image/png",
      },
      pathname: "vendors/vendor_123/logos/Ops_Logo_1.png",
      addRandomSuffix: true,
      maxSizeBytes: 2_097_152,
      expiresAt: expect.any(String),
    });
  });
});

describe("deleteVendorLogoIfOwned", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("deletes owned vendor logo URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockResolvedValue(undefined);

    const url =
      "https://abc.public.blob.vercel-storage.com/vendors/vendor_123/logos/logo-xyz.png";

    await deleteVendorLogoIfOwned(url, "vendor_123");

    expect(delMock).toHaveBeenCalledWith(url, { token: "rw_token" });
  });

  it("ignores foreign, legacy flat, and invalid URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });

    await deleteVendorLogoIfOwned("https://example.com/evil.png", "vendor_123");
    await deleteVendorLogoIfOwned(
      "https://abc.public.blob.vercel-storage.com/vendor-logos/abcdef",
      "vendor_123",
    );
    await deleteVendorLogoIfOwned(
      "https://abc.public.blob.vercel-storage.com/vendors/other/logos/logo.png",
      "vendor_123",
    );
    await deleteVendorLogoIfOwned(null, "vendor_123");

    expect(delMock).not.toHaveBeenCalled();
  });

  it("captures delete failures without throwing", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockRejectedValue(new Error("blob delete failed"));

    const url =
      "https://abc.public.blob.vercel-storage.com/vendors/vendor_123/logos/logo-xyz.png";

    await expect(
      deleteVendorLogoIfOwned(url, "vendor_123"),
    ).resolves.toBeUndefined();
    expect(captureExceptionMock).toHaveBeenCalled();
  });
});

describe("deleteTaskFileIfOwned", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("deletes owned task file URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockResolvedValue(undefined);

    const url =
      "https://abc.public.blob.vercel-storage.com/tasks/tsk_123/report-xyz.pdf";

    await deleteTaskFileIfOwned(url, "tsk_123");

    expect(delMock).toHaveBeenCalledWith(url, { token: "rw_token" });
  });

  it("ignores foreign or invalid URLs", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });

    await deleteTaskFileIfOwned("https://example.com/evil.pdf", "tsk_123");
    await deleteTaskFileIfOwned(
      "https://abc.public.blob.vercel-storage.com/tasks/other/report.pdf",
      "tsk_123",
    );
    await deleteTaskFileIfOwned(null, "tsk_123");

    expect(delMock).not.toHaveBeenCalled();
  });

  it("captures delete failures without throwing", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockRejectedValue(new Error("blob delete failed"));

    const url =
      "https://abc.public.blob.vercel-storage.com/tasks/tsk_123/report-xyz.pdf";

    await expect(
      deleteTaskFileIfOwned(url, "tsk_123"),
    ).resolves.toBeUndefined();
    expect(captureExceptionMock).toHaveBeenCalled();
  });
});

describe("deleteChatRoomFilesIfOwned", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  it("deletes owned chat-file URLs for the sender prefix", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockResolvedValue(undefined);

    const owned =
      "https://abc.public.blob.vercel-storage.com/users/user_1/chats/room_1/file-xyz.pdf";
    const drive =
      "https://abc.public.blob.vercel-storage.com/users/user_1/docs/notes.pdf";
    const otherUser =
      "https://abc.public.blob.vercel-storage.com/users/other/chats/room_1/file.pdf";

    await deleteChatRoomFilesIfOwned(
      [owned, drive, otherUser, null],
      { kind: "user", userId: "user_1" },
      "room_1",
    );

    expect(delMock).toHaveBeenCalledTimes(1);
    expect(delMock).toHaveBeenCalledWith(owned, { token: "rw_token" });
  });

  it("deletes coworker and soko-bot chat-file prefixes", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockResolvedValue(undefined);

    const coworkerOwned =
      "https://abc.public.blob.vercel-storage.com/coworkers/cow_1/chats/room_1/a.txt";
    const sokoBotOwned =
      "https://abc.public.blob.vercel-storage.com/soko-bots/bot_1/chats/room_1/b.txt";

    await deleteChatRoomFilesIfOwned(
      [coworkerOwned],
      { kind: "coworker", coworkerId: "cow_1" },
      "room_1",
    );
    await deleteChatRoomFilesIfOwned(
      [sokoBotOwned],
      { kind: "sokoBot", sokoBotId: "bot_1" },
      "room_1",
    );

    expect(delMock).toHaveBeenCalledWith(coworkerOwned, { token: "rw_token" });
    expect(delMock).toHaveBeenCalledWith(sokoBotOwned, { token: "rw_token" });
  });

  it("captures delete failures without throwing", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "rw_token" });
    delMock.mockRejectedValue(new Error("blob delete failed"));

    const url =
      "https://abc.public.blob.vercel-storage.com/users/user_1/chats/room_1/file-xyz.pdf";

    await expect(
      deleteChatRoomFilesIfOwned(
        [url],
        { kind: "user", userId: "user_1" },
        "room_1",
      ),
    ).resolves.toBeUndefined();
    expect(captureExceptionMock).toHaveBeenCalled();
  });
});

describe("createChatRoomFileUploadLink", () => {
  afterEach(() => {
    vi.resetAllMocks();
  });

  function mockSigning() {
    issueSignedTokenMock.mockResolvedValue({
      delegationToken: "delegation",
      clientSigningToken: "signing",
      validUntil: Date.now() + 60_000,
    });
    presignUrlMock.mockResolvedValue({
      presignedUrl: "https://vercel.com/api/blob/?pathname=x&sig=1",
    });
  }

  it("signs a one-use PUT for a pathname Core picks, so the public URL is known", async () => {
    mockSigning();
    const before = Date.now();

    const link = await createChatRoomFileUploadLink(
      "user_1",
      "room_1",
      { filename: "Launch shot.png", contentType: "image/png", size: 2048 },
      "vercel_blob_rw_StoreAbc123_secret",
    );

    const [, options] = presignUrlMock.mock.calls[0] ?? [];
    expect(options).toMatchObject({
      operation: "put",
      access: "public",
      allowedContentTypes: ["image/png"],
      maximumSizeInBytes: 2048,
      addRandomSuffix: false,
      allowOverwrite: false,
    });
    expect(options.pathname).toMatch(
      /^users\/user_1\/chats\/room_1\/Launch_shot-[0-9a-f]{32}\.png$/,
    );
    expect(options.validUntil).toBeGreaterThanOrEqual(before + 15 * 60_000);
    expect(options.validUntil).toBeLessThanOrEqual(Date.now() + 15 * 60_000);
    expect(link).toEqual({
      uploadUrl: "https://vercel.com/api/blob/?pathname=x&sig=1",
      url: `https://storeabc123.public.blob.vercel-storage.com/${options.pathname}`,
      expiresAt: new Date(options.validUntil).toISOString(),
    });
  });

  it("picks a new pathname for every link", async () => {
    mockSigning();
    const file = { filename: "a.png", contentType: "image/png", size: 1 };

    const first = await createChatRoomFileUploadLink(
      "u",
      "r",
      file,
      "vercel_blob_rw_S_x",
    );
    const second = await createChatRoomFileUploadLink(
      "u",
      "r",
      file,
      "vercel_blob_rw_S_x",
    );

    expect(first.url).not.toBe(second.url);
  });
});
