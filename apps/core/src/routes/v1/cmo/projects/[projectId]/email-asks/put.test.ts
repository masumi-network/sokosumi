import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";

/** A member turns Cuso's asks by email on or off (SOKD-706). */

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const PROJECT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-000000000006";

const m = vi.hoisted(() => ({ setCusoEmailAsks: vi.fn() }));

vi.mock("@/services/cuso-email-asks.service", () => ({
  setCusoEmailAsks: m.setCusoEmailAsks,
}));

let app: OpenAPIHonoWithAuth;
beforeAll(async () => {
  const { default: mount } = await import("./put");
  app = new OpenAPIHonoWithAuth();
  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user-1",
      organizationId: null,
      role: "user",
      authenticationMethod: "oauth",
      oauthClientId: "cmo-oauth-client",
    });
    return await next();
  });
  mount(app);
  app.onError(errorHandler);
});

function put(body: unknown) {
  return app.request(`/projects/${PROJECT_ID}/email-asks`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("PUT /projects/{projectId}/email-asks", () => {
  it("sets the member's choice for this Cuso", async () => {
    m.setCusoEmailAsks.mockResolvedValue({
      enabled: true,
      recoveryEmails: true,
    });

    const response = await put({ enabled: true });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { enabled: true, recoveryEmails: true },
    });
    expect(m.setCusoEmailAsks).toHaveBeenCalledWith(
      { userId: "user-1", projectId: PROJECT_ID },
      { enabled: true },
    );
  });

  it("turns the person's reminders about unfinished steps off alone", async () => {
    m.setCusoEmailAsks.mockResolvedValue({
      enabled: false,
      recoveryEmails: false,
    });

    const response = await put({ recoveryEmails: false });

    expect(response.status).toBe(200);
    expect(m.setCusoEmailAsks).toHaveBeenCalledWith(
      { userId: "user-1", projectId: PROJECT_ID },
      { recoveryEmails: false },
    );
  });

  it("answers 404 when the member has no Cuso there", async () => {
    const { CmoNotFoundError } = await import("@/services/cmo-cuso.service");
    m.setCusoEmailAsks.mockRejectedValue(
      new CmoNotFoundError("Cuso is not hired yet"),
    );

    expect((await put({ enabled: false })).status).toBe(404);
  });

  it("refuses a body without the choice", async () => {
    expect((await put({})).status).toBe(422);
    expect(m.setCusoEmailAsks).not.toHaveBeenCalled();
  });
});
