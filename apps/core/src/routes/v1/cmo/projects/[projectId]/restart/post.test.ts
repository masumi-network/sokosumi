import { beforeEach, describe, expect, it, vi } from "vitest";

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

const restartCmoInPlace = vi.hoisted(() => vi.fn());
vi.mock("@/services/cmo-hiring.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/services/cmo-hiring.service")>()),
  restartCmoInPlace,
}));

import mountRestartCmoForProject from "./post";

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000042";

function createApp(role: string, actor: "user" | "coworker" = "user") {
  const app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    if (actor === "user") {
      c.set("authContext", {
        actor: "user",
        userId: "admin-1",
        organizationId: null,
        role,
        authenticationMethod: "oauth",
        oauthClientId: "cmo-oauth-client",
      });
    } else {
      c.set("authContext", {
        actor: "coworker",
        coworkerId: "coworker-1",
        vendorId: "vendor-1",
      });
    }
    return await next();
  });
  mountRestartCmoForProject(app);
  app.onError(errorHandler);
  return app;
}

describe("POST /v1/cmo/projects/:projectId/restart", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects non-admin users with 403 before invoking the service", async () => {
    const response = await createApp("user").request(
      `/projects/${PROJECT_ID}/restart`,
      { method: "POST" },
    );

    expect(response.status).toBe(403);
    expect(restartCmoInPlace).not.toHaveBeenCalled();
  });

  it("rejects agent actors with 403", async () => {
    const response = await createApp("admin", "coworker").request(
      `/projects/${PROJECT_ID}/restart`,
      { method: "POST" },
    );

    expect(response.status).toBe(403);
    expect(restartCmoInPlace).not.toHaveBeenCalled();
  });

  it.each(["admin", "user,admin"])(
    "returns 201 for platform admin role %s",
    async (role) => {
      restartCmoInPlace.mockResolvedValueOnce({
        restarted: true,
        turnId: "turn-fresh-1",
      });

      const response = await createApp(role).request(
        `/projects/${PROJECT_ID}/restart`,
        { method: "POST" },
      );

      expect(response.status).toBe(201);
      expect(await response.json()).toMatchObject({
        data: { restarted: true, turnId: "turn-fresh-1" },
      });
      expect(restartCmoInPlace).toHaveBeenCalledExactlyOnceWith({
        adminUserId: "admin-1",
        projectId: PROJECT_ID,
      });
    },
  );

  it("returns 404 when the project has no live Cuso", async () => {
    restartCmoInPlace.mockRejectedValueOnce(
      new CmoNotFoundError("Cuso is not hired yet"),
    );

    const response = await createApp("admin").request(
      `/projects/${PROJECT_ID}/restart`,
      { method: "POST" },
    );

    expect(response.status).toBe(404);
  });

  it("returns 409 on conflict", async () => {
    restartCmoInPlace.mockRejectedValueOnce(
      new CmoConflictError(
        "No workspace member is available to start Cuso research",
      ),
    );

    const response = await createApp("admin").request(
      `/projects/${PROJECT_ID}/restart`,
      { method: "POST" },
    );

    expect(response.status).toBe(409);
  });
});
