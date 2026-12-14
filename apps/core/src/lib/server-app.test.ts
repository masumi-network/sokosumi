import { createHmac } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";

import * as env from "@/config/env";
import { auth } from "@/lib/auth";
import { coreLogEvents } from "@/test/core-log";

import { createCoreApp } from "./server-app";

const models = vi.hoisted(() => {
  vi.stubEnv("MAINTENANCE_MODE", "true");
  return vi.fn();
});

vi.mock("@/lib/db/prisma", () => ({
  default: new Proxy({}, { get: (_, key) => models(key) }),
}));

const { authCookies, secret } = await auth.$context;
vi.unstubAllEnvs();
const token = "test-session";
const signature = createHmac("sha256", secret).update(token).digest("base64");
const cookie = `${authCookies.sessionToken.name}=${token}.${encodeURIComponent(signature)}`;

beforeEach(() => {
  models.mockReset().mockImplementation((key) => {
    if (key === "session") {
      return {
        findFirst: async () => ({
          id: "session",
          token,
          userId: "user",
          expiresAt: new Date(Date.now() + 30 * 86_400_000),
          user: { id: "user", email: "alice@example.com" },
        }),
      };
    }
  });
});

function requestWithCookie(
  path = "/health",
  headers: Record<string, string> = {},
) {
  const app = createCoreApp();
  app.get("/health", (c) => c.text("OK"));
  return app.request(path, { headers: { cookie, ...headers } });
}

it.each([
  ["signed cookie", "/health", {}],
  ["Bearer token", "/health", { authorization: "Bearer test-token" }],
  ["auth request", "/auth/get-session", {}],
] as const)(
  "logs the maintenance 503 without accessing any model for %s",
  async (_, path, headers) => {
    const response = await requestWithCookie(path, headers);
    expect(response.status).toBe(503);
    expect(models).not.toHaveBeenCalled();
    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({ status: 503 }),
    );
  },
);

it("identifies a signed cookie outside maintenance", async () => {
  vi.spyOn(env, "getEnv").mockReturnValue({
    ...env.getEnv(),
    MAINTENANCE_MODE: false,
  });
  const response = await requestWithCookie();
  expect(response.status).toBe(200);
  expect(coreLogEvents()).toContainEqual(
    expect.objectContaining({ userId: "user" }),
  );
});
