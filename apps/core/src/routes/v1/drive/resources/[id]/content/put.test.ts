import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mount from "./put";

const mocks = vi.hoisted(() => ({
  resolveContext: vi.fn(),
  save: vi.fn(),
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
  saveFileText: mocks.save,
}));

const ID = "01960000-0000-7000-8000-000000000001";

function app() {
  const instance = new OpenAPIHonoWithAuth();
  instance.onError(errorHandler);
  mount(instance);
  return instance;
}

const put = (headers: Record<string, string>, body = "# Hi") =>
  app().request(`/${ID}/content?scope=me`, {
    method: "PUT",
    headers: { "content-type": "text/plain", ...headers },
    body,
  });

describe("PUT /drive/resources/{id}/content", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveContext.mockResolvedValue({
      workspaceId: "ws-1",
      actor: { kind: "interactive", userId: "user-1", organizationId: null },
      scope: "user",
      ownerId: "user-1",
    });
  });

  it("needs If-Match", async () => {
    expect((await put({})).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it("saves the text and returns the new tag", async () => {
    mocks.save.mockResolvedValue({
      entityTag: "x-2-b",
      contentRevision: 2,
      sizeBytes: 4,
    });
    const response = await put({ "if-match": '"x-1-b"' });
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({ ifMatch: '"x-1-b"', text: "# Hi" }),
    );
    expect((await response.json()).data.entityTag).toBe("x-2-b");
  });
});
