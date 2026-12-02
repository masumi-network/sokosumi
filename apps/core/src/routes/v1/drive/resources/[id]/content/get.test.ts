import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { serviceUnavailable } from "@/helpers/error";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mount from "./get";

const mocks = vi.hoisted(() => ({
  resolveContext: vi.fn(),
  openStream: vi.fn(),
}));

vi.mock("@/middleware/auth", async (original) => {
  const actual = await original<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});
vi.mock("@/helpers/file-workspace", () => ({
  resolveFileRequestContext: mocks.resolveContext,
}));
vi.mock("@/services/file-content.service", async (original) => ({
  ...(await original<typeof import("@/services/file-content.service")>()),
  openFileContentStream: mocks.openStream,
}));

const RESOURCE_ID = "01960000-0000-7000-8000-000000000001";

function app() {
  const instance = new OpenAPIHonoWithAuth();
  instance.onError(errorHandler);
  mount(instance);
  return instance;
}

describe("GET /drive/resources/{id}/content", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveContext.mockResolvedValue({
      workspaceId: "ws-1",
      actor: { kind: "interactive", userId: "user-1", organizationId: null },
    });
  });

  it("documents 200, 206, 302, 416, and 503 responses in OpenAPI", () => {
    const operation = app().getOpenAPI31Document({
      openapi: "3.1.0",
      info: { title: "Sokosumi API", version: "1.0.0" },
    }).paths?.["/{id}/content"]?.get;

    expect(Object.keys(operation?.responses ?? {})).toEqual(
      expect.arrayContaining(["200", "206", "302", "416", "503"]),
    );
  });

  it("redirects large files with 302 and private no-store cache control", async () => {
    mocks.openStream.mockResolvedValue({
      kind: "redirect",
      location: "https://blob.example/large-video.mp4",
    });

    const response = await app().request(`/${RESOURCE_ID}/content?scope=me`);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://blob.example/large-video.mp4",
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("streams partial byte ranges with 206, content-range, and accept-ranges", async () => {
    mocks.openStream.mockResolvedValue({
      kind: "stream",
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([1, 2, 3, 4]));
          controller.close();
        },
      }),
      contentType: "video/mp4",
      size: 4,
      displayName: "clip.mp4",
      entityTag: "res-1-1-b",
      inline: false,
      contentRange: "bytes 0-3/1000",
    });

    const response = await app().request(`/${RESOURCE_ID}/content?scope=me`, {
      headers: { range: "bytes=0-3" },
    });

    expect(mocks.openStream).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: RESOURCE_ID,
        range: "bytes=0-3",
      }),
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-3/1000");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-length")).toBe("4");
    expect(response.headers.get("content-type")).toBe("video/mp4");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toBe(
      "sandbox; default-src 'none'",
    );
  });

  it("advertises accept-ranges on full 200 stream responses", async () => {
    mocks.openStream.mockResolvedValue({
      kind: "stream",
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("hello"));
          controller.close();
        },
      }),
      contentType: "text/plain",
      size: 5,
      displayName: "notes.txt",
      entityTag: "res-1-1-b",
      inline: true,
      contentRange: null,
    });

    const response = await app().request(`/${RESOURCE_ID}/content?scope=me`);

    expect(response.status).toBe(200);
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-range")).toBeNull();
    expect(await response.text()).toBe("hello");
  });

  it("preserves 416 and 503 failures from storage", async () => {
    mocks.openStream.mockRejectedValueOnce(
      new HTTPException(416, { message: "Range Not Satisfiable" }),
    );
    const rangeFail = await app().request(`/${RESOURCE_ID}/content?scope=me`, {
      headers: { range: "bytes=999999-" },
    });
    expect(rangeFail.status).toBe(416);

    mocks.openStream.mockRejectedValueOnce(
      serviceUnavailable("Blob storage is not configured"),
    );
    const outage = await app().request(`/${RESOURCE_ID}/content?scope=me`);
    expect(outage.status).toBe(503);
  });
});
