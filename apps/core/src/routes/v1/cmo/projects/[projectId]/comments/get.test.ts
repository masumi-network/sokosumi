import { beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import mount from "./get";

const getCmoCommentsMock = vi.fn();

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

vi.mock("@/services/cmo-overview.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-overview.service")>();
  return {
    ...actual,
    getCmoComments: (...args: unknown[]) => getCmoCommentsMock(...args),
  };
});

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000010";
const COMMENT_ID = "11111111-1111-4111-8111-111111111111";

function createApp() {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
    });
    return await next();
  });
  app.onError(errorHandler);
  mount(app);
  return app;
}

describe("GET /projects/{projectId}/comments", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns paginated handled comments and forwards query filters", async () => {
    const cursor = `2026-11-22T08:05:00.000Z_${COMMENT_ID}`;
    getCmoCommentsMock.mockResolvedValueOnce({
      comments: [
        {
          id: COMMENT_ID,
          network: "linkedin",
          status: "owner",
          author: "Ana Ruiz",
          text: "Enterprise pricing?",
          reply: null,
          note: "Sales lead",
          handledAt: "2026-11-22T08:05:00.000Z",
          postUrl: "https://linkedin.com/posts/1",
        },
      ],
      total: 4,
      hasMore: true,
      nextCursor: cursor,
      networks: ["linkedin", "x"],
    });

    const app = createApp();
    const res = await app.request(
      `/projects/${PROJECT_ID}/comments?limit=25&network=linkedin&status=owner&cursor=${encodeURIComponent(cursor)}`,
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Record<string, unknown> };
    expect(body.data).toMatchObject({
      total: 4,
      hasMore: true,
      nextCursor: cursor,
      networks: ["linkedin", "x"],
    });
    expect(getCmoCommentsMock).toHaveBeenCalledWith(
      { userId: "user-1", projectId: PROJECT_ID },
      { limit: 25, cursor, network: "linkedin", status: "owner" },
    );
  });

  it("returns 404 when Cuso is not hired for the project", async () => {
    getCmoCommentsMock.mockResolvedValueOnce(null);

    const app = createApp();
    const res = await app.request(`/projects/${PROJECT_ID}/comments`);

    expect(res.status).toBe(404);
  });

  it("returns 422 on malformed cursor or invalid status", async () => {
    const app = createApp();

    const badCursor = await app.request(
      `/projects/${PROJECT_ID}/comments?cursor=not-a-valid-cursor`,
    );
    expect(badCursor.status).toBe(422);

    const badStatus = await app.request(
      `/projects/${PROJECT_ID}/comments?status=skipped`,
    );
    expect(badStatus.status).toBe(422);
    expect(getCmoCommentsMock).not.toHaveBeenCalled();
  });
});
