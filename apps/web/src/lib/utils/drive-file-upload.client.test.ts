import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const postDriveFilesMock = vi.fn();
const finalizeDriveFileMock = vi.fn();
const getBrowserCoreClientMock = vi.fn(() => ({ id: "browser-core-client" }));

vi.mock("@sokosumi/core-client", () => ({
  postDriveFiles: (...args: unknown[]) => postDriveFilesMock(...args),
  postDriveFilesFinalize: (...args: unknown[]) =>
    finalizeDriveFileMock(...args),
}));

vi.mock("@/lib/clients/core.browser.client", () => ({
  getBrowserCoreClient: () => getBrowserCoreClientMock(),
}));

import { uploadDriveFile } from "@/lib/utils/drive-file-upload.client";

function grantSession(overrides: Record<string, unknown> = {}) {
  return {
    data: {
      data: {
        uploadUrl: "https://blob.example/upload?sig=1",
        pathname: "drive/users/user_123/report.pdf",
        access: "public",
        method: "PUT",
        headers: { "Content-Type": "application/pdf" },
        expiresAt: "2026-08-18T12:00:00.000Z",
        maxSizeBytes: 104_857_600,
        addRandomSuffix: false,
        ...overrides,
      },
    },
  };
}

function mockXHR(status: number, responseText = "") {
  let lastInstance: Record<string, unknown> | null = null;

  const constructor = function XMLHttpRequestMock(
    this: Record<string, unknown>,
  ) {
    lastInstance = this;
    this.open = vi.fn();
    this.send = vi.fn();
    this.setRequestHeader = vi.fn();
    this.status = status;
    this.responseText = responseText;
    this.upload = {
      addEventListener: vi.fn(),
    };
    this.addEventListener = vi.fn(
      (event: string, handler: (...args: unknown[]) => void) => {
        if (event === "load") {
          setTimeout(() => {
            handler();
          }, 0);
        }
      },
    );
  } as unknown as typeof XMLHttpRequest;

  return { constructor, getInstance: () => lastInstance };
}

describe("uploadDriveFile", () => {
  let originalXHR: typeof XMLHttpRequest;

  beforeEach(() => {
    vi.clearAllMocks();
    finalizeDriveFileMock.mockResolvedValue({ data: undefined });
    vi.unstubAllGlobals();
    originalXHR = globalThis.XMLHttpRequest;
  });

  afterEach(() => {
    globalThis.XMLHttpRequest = originalXHR;
  });

  it("mints a session and PUTs the file to the presigned URL", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    const { constructor, getInstance } = mockXHR(
      200,
      JSON.stringify({
        url: "https://store.public.blob.vercel-storage.com/drive/users/user_123/report.pdf",
        pathname: "drive/users/user_123/report.pdf",
      }),
    );
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(grantSession());
    const onUploadProgress = vi.fn();
    finalizeDriveFileMock.mockResolvedValue({
      data: { data: { resourceId: "file-1" } },
    });

    const uploaded = await uploadDriveFile(file, {
      scope: "me",
      onUploadProgress,
    });

    expect(uploaded).toEqual({
      resourceId: "file-1",
      pathname: "drive/users/user_123/report.pdf",
      fileUrl:
        "https://store.public.blob.vercel-storage.com/drive/users/user_123/report.pdf",
    });
    const xhrInstance = getInstance();
    expect(postDriveFilesMock).toHaveBeenCalledWith({
      client: { id: "browser-core-client" },
      body: {
        filename: "report.pdf",
        contentType: "application/pdf",
        size: 5,
        scope: "me",
      },
      throwOnError: true,
    });
    expect(xhrInstance?.open).toHaveBeenCalledWith(
      "PUT",
      "https://blob.example/upload?sig=1",
    );
    expect(xhrInstance?.setRequestHeader).toHaveBeenCalledWith(
      "Content-Type",
      "application/pdf",
    );
    expect(xhrInstance?.setRequestHeader).toHaveBeenCalledWith(
      "x-content-type",
      "application/pdf",
    );
    expect(xhrInstance?.send).toHaveBeenCalledWith(file);
    expect(onUploadProgress).toHaveBeenCalledWith({ percentage: 100 });
  });

  it("resolves with a null file URL when the PUT response has none", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    const { constructor } = mockXHR(200);
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(grantSession());

    await expect(uploadDriveFile(file, { scope: "me" })).resolves.toEqual({
      pathname: "drive/users/user_123/report.pdf",
      fileUrl: null,
    });
  });

  it("rejects with duplicate error when Blob PUT returns 409", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    const { constructor } = mockXHR(409);
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(grantSession());
    const onUploadProgress = vi.fn();

    await expect(
      uploadDriveFile(file, { scope: "me", onUploadProgress }),
    ).rejects.toMatchObject({
      code: "duplicate",
      name: "DriveFileUploadError",
    });

    expect(onUploadProgress).not.toHaveBeenCalled();
  });

  it("rejects with internal error when Blob PUT returns 500", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    const { constructor } = mockXHR(500);
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(grantSession());
    const onUploadProgress = vi.fn();

    await expect(
      uploadDriveFile(file, { scope: "me", onUploadProgress }),
    ).rejects.toMatchObject({
      code: "internal",
      name: "DriveFileUploadError",
    });

    expect(onUploadProgress).not.toHaveBeenCalled();
  });

  it("includes organizationId when minting an org-scope upload", async () => {
    const file = new File(["x"], "notes.txt", { type: "text/plain" });
    const { constructor } = mockXHR(
      200,
      JSON.stringify({
        url: "https://store.public.blob.vercel-storage.com/drive/organizations/org_123/notes.txt",
      }),
    );
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(
      grantSession({
        uploadUrl: "https://blob.example/upload?sig=org",
        headers: { "Content-Type": "text/plain" },
      }),
    );

    await uploadDriveFile(file, {
      scope: "org",
      organizationId: "org_123",
    });

    expect(postDriveFilesMock).toHaveBeenCalledWith({
      client: { id: "browser-core-client" },
      body: {
        filename: "notes.txt",
        contentType: "text/plain",
        size: 1,
        scope: "org",
        organizationId: "org_123",
      },
      throwOnError: true,
    });
  });

  it("throws before PUT when the mint response has no uploadUrl", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    const { constructor, getInstance } = mockXHR(200);
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(grantSession({ uploadUrl: "" }));

    await expect(uploadDriveFile(file, { scope: "me" })).rejects.toMatchObject({
      code: "internal",
      name: "DriveFileUploadError",
    });

    expect(getInstance()).toBeNull();
  });

  it("detects duplicate from mint 409", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    postDriveFilesMock.mockRejectedValue({
      status: 409,
      message: "Conflict",
    });

    await expect(uploadDriveFile(file, { scope: "me" })).rejects.toMatchObject({
      code: "duplicate",
      name: "DriveFileUploadError",
    });
  });

  it("detects duplicate from Blob PUT 400 with 'already exists' body", async () => {
    const file = new File(["hello"], "report.pdf", {
      type: "application/pdf",
    });
    const { constructor } = mockXHR(
      400,
      "BlobAlreadyExists: The blob already exists.",
    );
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(grantSession());

    await expect(uploadDriveFile(file, { scope: "me" })).rejects.toMatchObject({
      code: "duplicate",
      name: "DriveFileUploadError",
    });
  });

  it("forwards optional projectId to both mint and finalize requests", async () => {
    const file = new File(["# Notes\n"], "Untitled.md", {
      type: "text/markdown",
    });
    const { constructor } = mockXHR(
      200,
      JSON.stringify({
        url: "https://store.public.blob.vercel-storage.com/drive/orgs/org_1/Untitled.md",
        pathname: "drive/orgs/org_1/Untitled.md",
      }),
    );
    vi.stubGlobal("XMLHttpRequest", constructor);
    postDriveFilesMock.mockResolvedValue(
      grantSession({
        pathname: "drive/orgs/org_1/Untitled.md",
        headers: { "Content-Type": "text/markdown" },
      }),
    );
    finalizeDriveFileMock.mockResolvedValue({
      data: { data: { resourceId: "doc-1" } },
    });

    const uploaded = await uploadDriveFile(file, {
      scope: "org",
      organizationId: "org_1",
      projectId: "019a0000-0000-7000-8000-000000000001",
    });

    expect(uploaded.resourceId).toBe("doc-1");
    expect(postDriveFilesMock).toHaveBeenCalledWith({
      client: { id: "browser-core-client" },
      body: {
        filename: "Untitled.md",
        contentType: "text/markdown",
        size: 8,
        scope: "org",
        organizationId: "org_1",
        projectId: "019a0000-0000-7000-8000-000000000001",
      },
      throwOnError: true,
    });
    expect(finalizeDriveFileMock).toHaveBeenCalledWith({
      client: { id: "browser-core-client" },
      body: {
        scope: "org",
        organizationId: "org_1",
        pathname: "drive/orgs/org_1/Untitled.md",
        projectId: "019a0000-0000-7000-8000-000000000001",
      },
      throwOnError: true,
    });
  });
});
