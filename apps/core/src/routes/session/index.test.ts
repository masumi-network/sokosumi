import { createHmac } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import api from "@/api";
import { auth } from "@/lib/auth";
import { coreLogEvents } from "@/test/core-log";

import { SESSION_READS_PER_MINUTE } from "./index";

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

function sessionCookie(signedWith: string, value = token) {
  const signature = createHmac("sha256", signedWith)
    .update(value)
    .digest("base64");
  return `${authCookies.sessionToken.name}=${value}.${encodeURIComponent(signature)}`;
}

const signedIn = sessionCookie(secret);
const findSession = vi.fn();
const updateSession = vi.fn();
/** Reads counted so far, by Redis key. */
const counts = new Map<string, number>();
const sessionReadKeys = () =>
  [...counts.keys()].filter((key) => key.startsWith("auth:session-read:"));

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

function read(path: string, cookie?: string, address = "192.0.2.1") {
  return api.fetch(
    new Request(`https://example.com${path}`, {
      headers: {
        "x-vercel-forwarded-for": address,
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
  counts.clear();
  evalRedis.mockReset().mockImplementation(async (_script, _keys, key) => {
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    return count;
  });
});

describe("GET /session", () => {
  it.each([
    ["no cookie", undefined],
    ["a badly signed cookie", sessionCookie("another-secret")],
    ["a malformed cookie", `${authCookies.sessionToken.name}=garbage`],
  ])(
    "answers null for %s without a database read or a count",
    async (_, cookie) => {
      for (const query of ["", "?disableCookieCache=true"]) {
        await read(`/session${query}`, cookie);
        expect(evalRedis).not.toHaveBeenCalled();
        const { route, betterAuth } = await readBoth(query, cookie);
        evalRedis.mockClear();
        expect(route).toMatchObject({ status: 200, body: null });
        expect(route).toEqual(betterAuth);
      }
      expect(models).not.toHaveBeenCalled();
    },
  );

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

    // One empty option is off; a repeated one is an array, which is on.
    for (const [query, reads] of [
      ["?disableCookieCache=", 0],
      ["?disableCookieCache=&disableCookieCache=", 1],
    ] as const) {
      for (const path of ["/session", "/auth/get-session"]) {
        findSession.mockClear();
        await read(`${path}${query}`, cached);
        expect(findSession).toHaveBeenCalledTimes(reads);
      }
    }
  });

  it("reads the session once and names the user in the request log", async () => {
    await read("/session", signedIn);
    expect(findSession).toHaveBeenCalledOnce();
    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({ path: "/session", userId: "user" }),
    );
  });

  it("does not count towards the per-address limit", async () => {
    for (let index = 0; index < 150; index++) {
      expect((await read("/session", signedIn)).status).toBe(200);
    }
    expect([...counts.values()]).toEqual([150]);
    expect(sessionReadKeys()).toHaveLength(1);

    const statuses: number[] = [];
    for (let index = 0; index < 101; index++) {
      statuses.push((await read("/auth/get-session", signedIn)).status);
    }
    expect(statuses.at(-1)).toBe(429);
  });

  it("limits one session wherever it reads from, and no other session", async () => {
    await read("/session", signedIn);
    const [key] = sessionReadKeys();
    expect(key).not.toContain(token);
    expect(key).not.toContain("192.0.2.1");

    counts.set(key, SESSION_READS_PER_MINUTE - 1);
    expect((await read("/session", signedIn)).status).toBe(200);

    findSession.mockClear();
    const limited = await read("/session", signedIn, "198.51.100.7");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(findSession).not.toHaveBeenCalled();

    const other = sessionCookie(secret, "another-session");
    expect((await read("/session", other)).status).toBe(200);
    expect(sessionReadKeys()).toHaveLength(2);
  });

  it("counts the cookie Better Auth reads when the name is repeated", async () => {
    const bad = sessionCookie("another-secret");
    await read("/session", `${signedIn}; ${bad}`);
    expect(findSession).toHaveBeenCalledOnce();
    expect(sessionReadKeys()).toHaveLength(1);

    await read("/session", `${bad}; ${signedIn}`);
    expect(findSession).toHaveBeenCalledOnce();
    expect([...counts.values()]).toEqual([1]);
  });

  it("keeps answering when Redis fails", async () => {
    evalRedis.mockRejectedValue(new Error("Redis unavailable"));
    expect((await read("/session", signedIn)).status).toBe(200);
    expect(coreLogEvents()).toContainEqual(
      expect.objectContaining({
        rateLimit: { failOpen: true, cause: "Error" },
      }),
    );
  });
});
