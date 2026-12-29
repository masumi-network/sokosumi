import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";

import mountDelete from "./[id]/delete";
import mountPatch from "./[id]/patch";
import mountPost from "./post";

const h = vi.hoisted(() => ({
  method: "session" as string,
  createRate: vi.fn(),
  updateRate: vi.fn(),
  deleteRate: vi.fn(),
}));

vi.mock("@/lib/agent-catalog/admin", () => ({
  createRate: h.createRate,
  updateRate: h.updateRate,
  deleteRate: h.deleteRate,
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const authMiddleware: typeof actual.authMiddleware = async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "user",
      userId: "user_admin",
      organizationId: null,
      role: "admin",
      authenticationMethod: h.method,
    } as AuthenticationContext);
    await next();
  };
  return { ...actual, authMiddleware };
});

const rate = {
  id: "rate_1",
  createdAt: new Date(),
  updatedAt: new Date(),
  unit: "usd",
  centsPerUnit: 10_000_000_000n,
};

function request(method: string, path: string, body?: object) {
  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  mountPost(app);
  mountPatch(app);
  mountDelete(app);
  return app.request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body && { body: JSON.stringify(body) }),
  });
}

const writes: [string, string, object?][] = [
  ["POST", "/", { unit: "usd", creditsPerUnit: 1 }],
  ["PATCH", "/rate_1", { creditsPerUnit: 1 }],
  ["DELETE", "/rate_1"],
];

describe("credit cost writes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const write of [h.createRate, h.updateRate, h.deleteRate]) {
      write.mockResolvedValue(rate);
    }
  });

  it.each(["api_key", "oauth"])("refuses an admin's %s", async (method) => {
    h.method = method;
    for (const [verb, path, body] of writes) {
      expect((await request(verb, path, body)).status).toBe(403);
    }
    expect(h.createRate).not.toHaveBeenCalled();
    expect(h.updateRate).not.toHaveBeenCalled();
    expect(h.deleteRate).not.toHaveBeenCalled();
  });

  it("accepts an admin's browser session", async () => {
    h.method = "session";
    for (const [verb, path, body] of writes) {
      expect((await request(verb, path, body)).ok).toBe(true);
    }
  });
});
