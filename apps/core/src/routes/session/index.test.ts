import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import api from "@/api";
import { auth } from "@/lib/auth";
import { coreLogEvents } from "@/test/core-log";

const { models, evalRedis } = vi.hoisted(() => ({
  models: vi.fn(),
  evalRedis: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: new Proxy({}, { get: (_, key) => models(key) }),
}));

vi.mock("@/lib/redis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/redis")>()),
  getRedisRateLimitClient: () => ({ status: "ready", eval: evalRedis }),
}));

// Better Auth turns its HTTP limits off outside production.
vi.mock("@/lib/auth", async (importOriginal) => {
  const { betterAuth } = await import("better-auth/minimal");
  const { options } = (await importOriginal<typeof import("@/lib/auth")>())
    .auth;
  return {
    auth: betterAuth({
      ...options,
      rateLimit: { ...options.rateLimit, enabled: true },
    }),
  };
});

const DAY_MS = 86_400_000;
const token = "test-session";
const { authCookies, secret, sessionConfig } = await auth.$context;

function sessionCookie(signedWith: string) {
  const signature = createHmac("sha256", signedWith)
    .update(token)
    .digest("base64");
  return `${authCookies.sessionToken.name}=${token}.${encodeURIComponent(signature)}`;
}

const signedIn = sessionCookie(secret);
const findSession = vi.fn();
const updateSession = vi.fn();

function storedSession(expiresAt: Date) {
  return {
    id: "session",
    token,
    userId: "user",
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    expiresAt,
    user: { id: "user", email: "alice@example.com", name: "Alice" },
  };
}

function read(path: string, cookie?: string) {
  return api.fetch(
    new Request(`https://example.com${path}`, {
      headers: {
        "x-vercel-forwarded-for": "192.0.2.1",
        ...(cookie ? { cookie } : {}),
      },
    }),
  );
}

/** What Web can observe, without the parts that differ on every request. */
async function contract(response: Response) {
  return {
    status: response.status,
    body: await response.json(),
    contentType: response.headers.get("content-type"),
    cacheControl: response.headers.get("cache-control"),
    pragma: response.headers.get("pragma"),
    // The cached session embeds a timestamp and its signature.
    setCookie: response.headers
      .getSetCookie()
      .map((value) => value.replace(/^([^=]+)=[^;]+/, "$1=<value>")),
  };
}

async function readBoth(query: string, cookie?: string) {
  const route = await contract(await read(`/session${query}`, cookie));
  const betterAuth = await contract(
    await read(`/auth/get-session${query}`, cookie),
  );
  return { route, betterAuth };
}

beforeEach(() => {
  const expiresAt = new Date(Date.now() + sessionConfig.expiresIn * 1000);
  findSession.mockReset().mockResolvedValue(storedSession(expiresAt));
  updateSession.mockReset().mockImplementation(async ({ data }) => ({
    ...storedSession(expiresAt),
    ...data,
  }));
  models.mockReset().mockImplementation((key) => {
    if (key === "session") {
      return {
        findFirst: findSession,
        update: updateSession,
        updateMany: updateSession,
      };
    }
  });
  evalRedis.mockReset().mockResolvedValue(1);
});

describe("GET /session", () => {
  it.each([
    ["no cookie", undefined],
    ["a badly signed cookie", sessionCookie("another-secret")],
    ["a malformed cookie", `${authCookies.sessionToken.name}=garbage`],
  ])("answers null for %s without a database read", async (_, cookie) => {
    for (const query of ["", "?disableCookieCache=true"]) {
      const { route, betterAuth } = await readBoth(query, cookie);
      expect(route).toMatchObject({ status: 200, body: null });
      expect(route).toEqual(betterAuth);
    }
    expect(models).not.toHaveBeenCalled();
  });

  it("returns the signed-in session like /auth/get-session", async () => {
    const { route, betterAuth } = await readBoth("", signedIn);
    expect(route).toMatchObject({
      status: 200,
      body: { session: { id: "session" }, user: { id: "user" } },
      cacheControl: expect.stringContaining("no-store"),
    });
    expect(route.setCookie).not.toEqual([]);
    expect(route).toEqual(betterAuth);
  });

  it("clears the cookies of an unknown session like /auth/get-session", async () => {
    findSession.mockResolvedValue(null);
    const { route, betterAuth } = await readBoth("", signedIn);
    expect(route).toMatchObject({ status: 200, body: null });
    expect(route.setCookie).toContainEqual(
      expect.stringContaining("Max-Age=0"),
    );
    expect(route).toEqual(betterAuth);
  });

  it("refreshes a session that is due like /auth/get-session", async () => {
    findSession.mockResolvedValue(storedSession(new Date(Date.now() + DAY_MS)));
    const response = await read("/session", signedIn);
    expect(updateSession).toHaveBeenCalledOnce();
    expect(response.headers.getSetCookie()).toContainEqual(
      expect.stringContaining(authCookies.sessionToken.name),
    );

    updateSession.mockClear();
    await read("/session?disableRefresh=true", signedIn);
    expect(updateSession).not.toHaveBeenCalled();

    const { route, betterAuth } = await readBoth("", signedIn);
    expect(route.setCookie).toEqual(betterAuth.setCookie);
  });

  it("serves the cached session until a fresh read is forced", async () => {
    const first = await read("/session", signedIn);
    const cookies = first.headers
      .getSetCookie()
      .map((value) => value.split(";")[0]);
    const cached = [signedIn, ...cookies].join("; ");

    findSession.mockClear();
    expect((await read("/session", cached)).status).toBe(200);
    expect(findSession).not.toHaveBeenCalled();

    await read("/session?disableCookieCache=true", cached);
    expect(findSession).toHaveBeenCalledOnce();
  });

  it("reads the session once and names the user in the request log", async () => {
    await read("/session", signedIn);
    expect(findSession).toHaveBeenCalledOnce();
    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({ path: "/session", userId: "user" }),
    );
  });

  it("does not count towards the per-address limit", async () => {
    let count = 0;
    evalRedis.mockImplementation(async () => ++count);

    for (let index = 0; index < 150; index++) {
      expect((await read("/session", signedIn)).status).toBe(200);
    }
    expect(evalRedis).not.toHaveBeenCalled();

    const statuses: number[] = [];
    for (let index = 0; index < 101; index++) {
      statuses.push((await read("/auth/get-session", signedIn)).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });
});
