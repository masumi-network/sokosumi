import { CHAT_ROOM_FILE_MAX_SIZE_BYTES } from "@sokosumi/utils";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getBetterAuthPublicBaseUrl } from "@/config/env";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

import mountPostChatRoomFileUploadUrl from "./upload-url";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { roomFindFirstMock, createLinkMock, getEnvMock } = vi.hoisted(() => ({
  roomFindFirstMock: vi.fn(),
  createLinkMock: vi.fn(),
  getEnvMock: vi.fn(),
}));

vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({ ...actual.getEnv(), ...getEnvMock() }),
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: { chatRoom: { findFirst: roomFindFirstMock } },
}));

vi.mock("@/lib/blob", () => ({
  createChatRoomFileUploadLink: (...args: unknown[]) => createLinkMock(...args),
}));

const ROOM_ID = "550e8400-e29b-41d4-a716-446655440000";
const USER_ID = "user_123";
const UPLOAD_URL =
  "https://vercel.com/api/blob/?pathname=users%2Fuser_123%2Fchats%2Fx.png&vercel-blob-signature=s";
const PUBLIC_URL = `https://store.public.blob.vercel-storage.com/users/${USER_ID}/chats/${ROOM_ID}/shot-abc.png`;
const EXPIRES_AT = "2026-11-30T12:15:00.000Z";

const USER: AuthenticationContext = {
  actor: "user",
  userId: USER_ID,
  organizationId: null,
  role: "user",
};

function createApp(authContext: AuthenticationContext = USER) {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    return await next();
  });
  mountPostChatRoomFileUploadUrl(app);
  return app;
}

function request(
  body: Record<string, unknown>,
  app: OpenAPIHonoWithAuth = createApp(),
) {
  return app.request(`/${ROOM_ID}/files/upload-url`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const PNG = { filename: "shot.png", contentType: "image/png", size: 2048 };

describe("POST /chats/rooms/{id}/files/upload-url", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "blob-token" });
    roomFindFirstMock.mockResolvedValue({
      id: ROOM_ID,
      organizationId: null,
      kind: "channel",
      directKey: null,
      userMembers: [{ userId: USER_ID, access: "member" }],
      coworkerMembers: [],
      sokoBotMembers: [],
    });
    createLinkMock.mockResolvedValue({
      uploadUrl: UPLOAD_URL,
      url: PUBLIC_URL,
      expiresAt: EXPIRES_AT,
    });
  });

  it("returns a one-use link: a PUT URL, a page for a person, and the public URL", async () => {
    const response = await request(PNG);

    expect(response.status).toBe(201);
    const { data } = await response.json();
    expect(data).toEqual({
      uploadUrl: UPLOAD_URL,
      method: "PUT",
      headers: { "x-content-type": "image/png" },
      pageUrl: `${getBetterAuthPublicBaseUrl()}/v1/public/chat-upload#${Buffer.from(UPLOAD_URL).toString("base64url")}`,
      url: PUBLIC_URL,
      expiresAt: EXPIRES_AT,
      maxSizeBytes: 2048,
    });
    expect(createLinkMock).toHaveBeenCalledWith(
      USER_ID,
      ROOM_ID,
      PNG,
      "blob-token",
    );
  });

  it("refuses a file over the size cap", async () => {
    const response = await request({
      ...PNG,
      size: CHAT_ROOM_FILE_MAX_SIZE_BYTES + 1,
    });

    expect(response.status).toBe(413);
    expect(createLinkMock).not.toHaveBeenCalled();
  });

  it.each([
    ["page.html", "text/html"],
    ["diagram.svg", "image/svg+xml"],
  ])(
    "grants active upload %s (%s) as plain text only",
    async (filename, contentType) => {
      const response = await request({ filename, contentType, size: 128 });

      expect(response.status).toBe(201);
      const { data } = await response.json();
      expect(data.headers).toEqual({ "x-content-type": "text/plain" });
      expect(createLinkMock).toHaveBeenCalledWith(
        USER_ID,
        ROOM_ID,
        { filename, contentType: "text/plain", size: 128 },
        "blob-token",
      );
    },
  );

  it("refuses a type outside the upload allowlist", async () => {
    const response = await request({
      filename: "setup.exe",
      contentType: "application/x-msdownload",
      size: 10,
    });

    expect(response.status).toBe(400);
    expect(createLinkMock).not.toHaveBeenCalled();
  });

  it("refuses a room the person can't write in", async () => {
    roomFindFirstMock.mockResolvedValueOnce(null);

    const response = await request(PNG);

    expect(response.status).toBe(404);
    expect(createLinkMock).not.toHaveBeenCalled();
  });

  it("is for people only", async () => {
    const response = await request(
      PNG,
      createApp({
        actor: "coworker",
        coworkerId: "cow_1",
        vendorId: "11111111-1111-7111-8111-111111111111",
      }),
    );

    expect(response.status).toBe(403);
    expect(createLinkMock).not.toHaveBeenCalled();
  });

  it("answers 503 when Blob storage is not configured", async () => {
    getEnvMock.mockReturnValue({ BLOB_READ_WRITE_TOKEN: "" });

    const response = await request(PNG);

    expect(response.status).toBe(503);
    expect(createLinkMock).not.toHaveBeenCalled();
  });
});
