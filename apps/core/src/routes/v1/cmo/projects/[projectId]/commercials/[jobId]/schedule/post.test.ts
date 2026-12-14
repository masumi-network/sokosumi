import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  CmoConflictError,
  CmoNotFoundError,
} from "@/services/cmo-cuso.service";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const { scheduleCmoCommercial, requireOverview } = vi.hoisted(() => ({
  scheduleCmoCommercial: vi.fn(),
  requireOverview: vi.fn(),
}));

vi.mock("@/services/cmo-commercials.service", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/cmo-commercials.service")>();
  return {
    ...actual,
    scheduleCmoCommercial,
  };
});

vi.mock("@/routes/v1/cmo/helpers", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/routes/v1/cmo/helpers")>();
  return {
    ...actual,
    requireOverview,
  };
});

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000002";
const JOB_ID = "cccccccc-cccc-4ccc-8ccc-000000000003";

let app: OpenAPIHonoWithAuth;

beforeAll(async () => {
  const { default: mount } = await import("./post");
  app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
    });
    await next();
  });
  app.onError(errorHandler);
  mount(app);
}, 30_000);

beforeEach(() => {
  vi.clearAllMocks();
  scheduleCmoCommercial.mockResolvedValue({ postIds: ["post-1"] });
  requireOverview.mockResolvedValue({ projectId: PROJECT_ID, commercials: [] });
});

describe("POST /projects/{projectId}/commercials/{jobId}/schedule", () => {
  it("schedules a weekly commercial and returns the updated overview", async () => {
    const res = await app.request(
      `/projects/${PROJECT_ID}/commercials/${JOB_ID}/schedule`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          channels: ["instagram", "tiktok"],
          scheduledAt: "2026-12-15T14:00:00.000Z",
          caption: "Launch faster with Acme.",
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(scheduleCmoCommercial).toHaveBeenCalledWith({
      userId: expect.any(String),
      projectId: PROJECT_ID,
      jobId: JOB_ID,
      channels: ["instagram", "tiktok"],
      scheduledAt: new Date("2026-12-15T14:00:00.000Z"),
      caption: "Launch faster with Acme.",
    });
    expect(requireOverview).toHaveBeenCalled();
  });

  it("rejects empty, invalid, or duplicate channels with 422", async () => {
    for (const body of [
      { channels: [] },
      { channels: ["linkedin"] },
      { channels: ["instagram", "instagram"] },
    ]) {
      const res = await app.request(
        `/projects/${PROJECT_ID}/commercials/${JOB_ID}/schedule`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      expect(res.status).toBe(422);
    }
    expect(scheduleCmoCommercial).not.toHaveBeenCalled();
  });

  it("maps service conflicts and missing commercials to 409 and 404", async () => {
    scheduleCmoCommercial.mockRejectedValueOnce(
      new CmoConflictError("Connect Instagram in Channels before scheduling."),
    );
    const conflictRes = await app.request(
      `/projects/${PROJECT_ID}/commercials/${JOB_ID}/schedule`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channels: ["tiktok"] }),
      },
    );
    expect(conflictRes.status).toBe(409);

    scheduleCmoCommercial.mockRejectedValueOnce(
      new CmoNotFoundError("Weekly commercial not found"),
    );
    const notFoundRes = await app.request(
      `/projects/${PROJECT_ID}/commercials/${JOB_ID}/schedule`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ channels: ["tiktok"] }),
      },
    );
    expect(notFoundRes.status).toBe(404);
  });
});
