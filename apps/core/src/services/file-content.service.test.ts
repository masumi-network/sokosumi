import { BlobNotFoundError } from "@vercel/blob";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serviceUnavailable } from "@/helpers/error";

const mocks = vi.hoisted(() => ({
  queryRaw: vi.fn(),
  driveRead: vi.fn(),
  driveReadUrl: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: { $queryRaw: mocks.queryRaw },
}));
vi.mock("@/lib/drive-blob", () => ({
  driveRead: mocks.driveRead,
  driveReadUrl: mocks.driveReadUrl,
}));

import {
  contentDispositionFor,
  contentSecurityPolicyFor,
  entityTagFor,
  FILE_PREVIEW_MAX_BYTES,
  isInlineRenderable,
  openFileContentStream,
  openStoredFileContentStream,
} from "./file-content.service";

describe("isInlineRenderable", () => {
  it.each([
    "text/plain",
    "text/markdown",
    "text/csv",
    "application/json",
    "application/pdf",
    "image/png",
    "image/jpeg",
    "image/gif",
    "image/webp",
  ])("renders %s in place", (type) => {
    expect(isInlineRenderable(type)).toBe(true);
  });

  it("ignores parameters and case on the way in", () => {
    expect(isInlineRenderable("TEXT/Markdown; charset=utf-8")).toBe(true);
  });

  it.each([
    // The two that matter: a stored page or vector image rendered inline on
    // our own origin would run as a same-origin document.
    "text/html",
    "image/svg+xml",
    "application/xhtml+xml",
    "application/javascript",
    "application/octet-stream",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ])("refuses to render %s in place", (type) => {
    expect(isInlineRenderable(type)).toBe(false);
  });

  it("refuses an absent type rather than guessing", () => {
    expect(isInlineRenderable(null)).toBe(false);
  });
});

describe("contentDispositionFor", () => {
  /**
   * `filename*` has to be valid pct-encoding or the browser discards the
   * parameter and falls back to the ASCII `filename`, which for a
   * non-Latin name is a row of underscores.
   *
   * The budget was applied by slicing the *encoded* string, which cuts
   * inside a `%XX` escape. An ordinary 94-character Japanese filename was
   * enough: the value ended `…%8A%E6%9B` and `decodeURIComponent` threw.
   */
  it.each([
    ["an ordinary Japanese filename", `${"報告書".repeat(30)}.pdf`],
    ["a long name ending in a multi-byte character", `${"a".repeat(239)}€.pdf`],
    ["an astral character", `${"x".repeat(200)}${"\u{1F4C4}".repeat(20)}.pdf`],
    ["a plain short name", "notes.md"],
  ])("emits a decodable filename* for %s", (_label, name) => {
    const header = contentDispositionFor(name, false);
    const encoded = header.split("filename*=UTF-8''")[1];

    expect(encoded).toBeDefined();
    // The property that matters: a browser can decode it at all.
    expect(() => decodeURIComponent(encoded)).not.toThrow();
    // And what it decodes to is a prefix of the real name, not mojibake.
    expect(name.startsWith(decodeURIComponent(encoded))).toBe(true);
    expect(encoded.length).toBeLessThanOrEqual(240);
  });

  it("offers a renderable file inline and everything else as an attachment", () => {
    expect(contentDispositionFor("notes.md", true)).toContain("inline;");
    expect(contentDispositionFor("notes.md", false)).toContain("attachment;");
  });

  it("keeps an ordinary name readable and repeats it encoded", () => {
    expect(contentDispositionFor("quarterly report.pdf", true)).toBe(
      `inline; filename="quarterly report.pdf"; filename*=UTF-8''quarterly%20report.pdf`,
    );
  });

  it("drops the characters that would break out of the header", () => {
    const value = contentDispositionFor('ev"il\r\nX-Injected: 1.txt', true);

    // The injection needs a line break to start a second header, and a quote
    // to end the filename early. Neither survives. The remaining text is
    // inert: it is just an odd filename inside one quoted value.
    expect(value).not.toContain("\r");
    expect(value).not.toContain("\n");
    expect(value).toBe(
      `inline; filename="evilX-Injected: 1.txt"; filename*=UTF-8''${encodeURIComponent('ev"il\r\nX-Injected: 1.txt')}`,
    );

    // One opening and one closing quote around the plain filename, so nothing
    // after it can be read as a new parameter.
    expect(value.split('"')).toHaveLength(3);
  });

  it("drops a backslash rather than escaping it", () => {
    expect(contentDispositionFor("a\\b.txt", true)).toContain(
      'filename="ab.txt"',
    );
  });

  it("transliterates non-ASCII for the plain form and keeps it in the encoded one", () => {
    const value = contentDispositionFor("繰越.txt", true);

    expect(value).toContain('filename="__.txt"');
    expect(value).toContain(encodeURIComponent("繰越.txt"));
  });

  it("percent-encodes the characters RFC 5987 leaves out of a value", () => {
    expect(contentDispositionFor("Anna's (draft)*.pdf", false)).toBe(
      `attachment; filename="Anna's (draft)*.pdf"; filename*=UTF-8''Anna%27s%20%28draft%29%2A.pdf`,
    );
  });

  it("encodes a name holding a lone surrogate instead of throwing", () => {
    const value = contentDispositionFor("a\uD800b.pdf", false);

    expect(value).toContain("filename*=UTF-8''a%EF%BF%BDb.pdf");
  });

  it("never emits an empty plain filename", () => {
    // Built rather than written as escapes: the formatter rewrites literal
    // control-character escapes in source, so writing them here would leave
    // raw control bytes in the file. A name of only control characters
    // strips to nothing, and nothing is not a filename.
    const controlOnly = String.fromCharCode(1, 2, 31, 127);

    expect(contentDispositionFor(controlOnly, true)).toContain(
      'filename="file"',
    );
    expect(contentDispositionFor("", true)).toContain('filename="file"');
  });
});

describe("contentSecurityPolicyFor", () => {
  it.each([
    "text/markdown",
    "text/html",
    "image/svg+xml",
    "application/octet-stream",
    // PDF included: the relaxation it once had is gone, because it never
    // made the sandboxed frame render.
    "application/pdf",
    "application/pdf; charset=binary",
  ])("gives %s an opaque origin and nothing else", (type) => {
    expect(contentSecurityPolicyFor(type)).toBe("sandbox; default-src 'none'");
  });

  it("never grants scripting or a same origin to served bytes", () => {
    for (const type of ["application/pdf", "text/html", "text/markdown"]) {
      const policy = contentSecurityPolicyFor(type);
      expect(policy).not.toContain("allow-scripts");
      expect(policy).not.toContain("allow-same-origin");
    }
  });
});

describe("entityTagFor", () => {
  it("changes when a re-upload changes the bytes", () => {
    // A re-upload to the same pathname keeps the object key and bumps
    // `contentRevision`. The old tag was the object key, so it did not move
    // — a validator that cannot invalidate. Nothing serves a 304 today, but
    // the first person to add conditional requests would have shipped a
    // cache that shows the previous document forever.
    const before = entityTagFor({ resourceId: "res-1", contentRevision: 1 });
    const after = entityTagFor({ resourceId: "res-1", contentRevision: 2 });

    expect(before).not.toBe(after);
  });

  it("never matches a tag served while text files went out empty", () => {
    // Browsers cached those empty bodies, and a matching tag gets a 304.
    expect(entityTagFor({ resourceId: "res-1", contentRevision: 1 })).not.toBe(
      "res-1-1",
    );
  });

  it("is stable for the same revision", () => {
    // It still has to be a usable validator: same bytes, same tag.
    expect(entityTagFor({ resourceId: "res-1", contentRevision: 3 })).toBe(
      entityTagFor({ resourceId: "res-1", contentRevision: 3 }),
    );
  });

  it("never carries the storage coordinate", () => {
    // The web proxy forwards this header verbatim, and the blob store is
    // public with `addRandomSuffix: false`, so the pathname is the public
    // URL's path. This module claims the object key never leaves the
    // server; the ETag used to be exactly that key.
    const tag = entityTagFor({ resourceId: "res-1", contentRevision: 1 });

    expect(tag).not.toContain("drive/");
    expect(tag).not.toContain("/");
  });
});

describe("openStoredFileContentStream", () => {
  const BASE_INPUT = {
    objectKey: "drive/users/user-1/demo.mp4",
    displayName: "demo.mp4",
    mimeType: "video/mp4",
    entityTag: "res-1-1-b",
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects large files above 25 MB using metadata size without opening a stream", async () => {
    mocks.driveReadUrl.mockResolvedValue("https://blob.example/demo.mp4");

    const result = await openStoredFileContentStream({
      ...BASE_INPUT,
      sizeBytes: 74_029_465,
    });

    expect(result).toEqual({
      kind: "redirect",
      location: "https://blob.example/demo.mp4",
    });
    expect(mocks.driveRead).not.toHaveBeenCalled();
    expect(mocks.driveReadUrl).toHaveBeenCalledWith(
      BASE_INPUT.objectKey,
      5 * 60 * 1000,
      { download: undefined },
    );
  });

  it("passes the download flag to driveReadUrl when redirecting a large file", async () => {
    mocks.driveReadUrl.mockResolvedValue(
      "https://blob.example/demo.mp4?download=1",
    );

    const result = await openStoredFileContentStream({
      ...BASE_INPUT,
      sizeBytes: FILE_PREVIEW_MAX_BYTES + 1,
      download: true,
    });

    expect(result).toEqual({
      kind: "redirect",
      location: "https://blob.example/demo.mp4?download=1",
    });
    expect(mocks.driveReadUrl).toHaveBeenCalledWith(
      BASE_INPUT.objectKey,
      5 * 60 * 1000,
      { download: true },
    );
  });

  it("cancels the stream and redirects when storage size exceeds 25 MB with null metadata size", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const stream = new ReadableStream({ cancel });
    mocks.driveRead.mockResolvedValue({
      stream,
      contentType: "video/mp4",
      size: FILE_PREVIEW_MAX_BYTES + 10,
      access: "public",
      contentRange: null,
    });
    mocks.driveReadUrl.mockResolvedValue("https://blob.example/demo.mp4");

    const result = await openStoredFileContentStream({
      ...BASE_INPUT,
      sizeBytes: null,
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: "redirect",
      location: "https://blob.example/demo.mp4",
    });
  });

  it("cancels a partial range stream and redirects when Content-Range total exceeds 25 MB", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const stream = new ReadableStream({ cancel });
    mocks.driveRead.mockResolvedValue({
      stream,
      contentType: "video/mp4",
      size: 2,
      access: "public",
      contentRange: "bytes 0-1/74029465",
    });
    mocks.driveReadUrl.mockResolvedValue("https://blob.example/demo.mp4");

    const result = await openStoredFileContentStream({
      ...BASE_INPUT,
      sizeBytes: null,
      range: "bytes=0-1",
    });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(result).toEqual({
      kind: "redirect",
      location: "https://blob.example/demo.mp4",
    });
  });

  it("maps a missing large blob to 404 and preserves 503 storage outages", async () => {
    mocks.driveReadUrl.mockRejectedValueOnce(new BlobNotFoundError());
    await expect(
      openStoredFileContentStream({
        ...BASE_INPUT,
        sizeBytes: FILE_PREVIEW_MAX_BYTES + 1,
      }),
    ).rejects.toMatchObject({ status: 404 });

    mocks.driveReadUrl.mockRejectedValueOnce(
      serviceUnavailable("Blob storage is not configured"),
    );
    await expect(
      openStoredFileContentStream({
        ...BASE_INPUT,
        sizeBytes: FILE_PREVIEW_MAX_BYTES + 1,
      }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it("reads text past the CDN copy so an edited file is never served stale", async () => {
    mocks.driveRead.mockResolvedValue({
      stream: new ReadableStream(),
      contentType: "text/markdown",
      size: 5,
      access: "public",
      contentRange: null,
    });

    await openStoredFileContentStream({
      ...BASE_INPUT,
      mimeType: "text/markdown",
      sizeBytes: 5,
    });

    expect(mocks.driveRead).toHaveBeenCalledWith(BASE_INPUT.objectKey, {
      range: undefined,
      useCache: false,
    });
  });

  it("forwards byte ranges for files up to 25 MB and returns contentRange", async () => {
    const stream = new ReadableStream();
    mocks.driveRead.mockResolvedValue({
      stream,
      contentType: "video/mp4",
      size: 1024,
      access: "public",
      contentRange: "bytes 0-1023/5000000",
    });

    const result = await openStoredFileContentStream({
      ...BASE_INPUT,
      sizeBytes: 5_000_000,
      range: "bytes=0-1023",
    });

    expect(mocks.driveRead).toHaveBeenCalledWith(BASE_INPUT.objectKey, {
      range: "bytes=0-1023",
      useCache: true,
    });
    expect(result).toEqual({
      kind: "stream",
      stream,
      contentType: "video/mp4",
      size: 1024,
      displayName: "demo.mp4",
      entityTag: "res-1-1-b",
      inline: false,
      contentRange: "bytes 0-1023/5000000",
    });
  });

  it("answers 416 when storage rejects an unsatisfiable byte range", async () => {
    mocks.driveRead.mockRejectedValue(
      new Error("Vercel Blob: Failed to fetch blob: 416 Range Not Satisfiable"),
    );

    const caught = await openStoredFileContentStream({
      ...BASE_INPUT,
      sizeBytes: 5_000_000,
      range: "bytes=9999999-",
    }).catch((error: unknown) => error);

    expect(caught).toBeInstanceOf(HTTPException);
    expect((caught as HTTPException).status).toBe(416);
  });

  it("forwards range through openFileContentStream after authorizing the resource", async () => {
    const stream = new ReadableStream();
    mocks.queryRaw.mockResolvedValue([
      {
        resourceId: "res-1",
        displayName: "clip.mp4",
        mimeType: "video/mp4",
        sizeBytes: 4_000_000,
        objectKey: "drive/users/user-1/clip.mp4",
        contentRevision: 2,
      },
    ]);
    mocks.driveRead.mockResolvedValue({
      stream,
      contentType: "video/mp4",
      size: 100,
      access: "public",
      contentRange: "bytes 0-99/4000000",
    });

    const result = await openFileContentStream({
      workspaceId: "ws-1",
      actor: { kind: "interactive", userId: "user-1", organizationId: null },
      resourceId: "res-1",
      range: "bytes=0-99",
    });

    expect(mocks.driveRead).toHaveBeenCalledWith(
      "drive/users/user-1/clip.mp4",
      { range: "bytes=0-99", useCache: true },
    );
    expect(result).toMatchObject({
      kind: "stream",
      size: 100,
      contentRange: "bytes 0-99/4000000",
    });
  });
});
