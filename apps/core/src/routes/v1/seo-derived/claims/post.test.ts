import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import fixture from "@/test-fixtures/seo-derived-search-console.json";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import mount from "./post";

const { claimSeoDerived, recordSeoDerivedResult } = vi.hoisted(() => ({
  claimSeoDerived: vi.fn(),
  recordSeoDerivedResult: vi.fn(),
}));
vi.mock("@/middleware/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/middleware/auth")>()),
  authMiddleware: (await import("@/test-fixtures/auth-middleware"))
    .stubAuthMiddleware,
}));
vi.mock("@/services/seo-derived-claims", () => ({
  claimSeoDerived,
  recordSeoDerivedResult,
}));

const WORKER = "seo-worker";
const CLAIM_ID = "0196f1a2-7b3c-7d4e-8f50-123456789abc";
const env = getEnv();
const previous = env.SEO_ANALYSIS_EXECUTOR;
const worker = (
  extra: Partial<Extract<AuthenticationContext, { actor: "coworker" }>> = {},
): AuthenticationContext => ({
  actor: "coworker",
  coworkerId: WORKER,
  vendorId: TEST_VENDOR_ID,
  ...extra,
});

function app(authContext: AuthenticationContext) {
  const hono = new OpenAPIHonoWithAuth();
  hono.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", authContext);
    await next();
  });
  mount(hono);
  return hono;
}

const post = (
  authContext: AuthenticationContext,
  path: string,
  body: unknown,
) =>
  app(authContext).request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const claim = (authContext: AuthenticationContext) =>
  post(authContext, "/claims", { feeds: ["search_console"] });
const result = (authContext: AuthenticationContext, body = fixture.result) =>
  post(authContext, `/claims/${CLAIM_ID}/result`, body);

describe("SEO derivation claim routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    claimSeoDerived.mockResolvedValue(null);
    recordSeoDerivedResult.mockResolvedValue({
      derivationId: fixture.result.derivationId,
      feed: "search_console",
      state: "derived",
    });
    env.SEO_ANALYSIS_EXECUTOR = {
      canUsePaidSearchData: true,
      canSchedule: true,
      mode: "global",
      coworkerId: WORKER,
    };
  });
  afterEach(() => {
    env.SEO_ANALYSIS_EXECUTOR = previous;
  });

  it.each<[string, AuthenticationContext]>([
    [
      "a user",
      { actor: "user", userId: "u1", organizationId: null, role: "user" },
    ],
    ["a worker with no vendor identity", worker({ vendorId: "" })],
    ["another coworker", worker({ coworkerId: "someone-else" })],
    [
      "the worker acting for a user",
      worker({ context: { userId: "u1", organizationId: null } }),
    ],
  ])("refuses %s on both routes before the queue", async (_who, actor) => {
    expect((await claim(actor)).status).toBe(403);
    expect((await result(actor)).status).toBe(403);
    expect(claimSeoDerived).not.toHaveBeenCalled();
    expect(recordSeoDerivedResult).not.toHaveBeenCalled();
  });

  it("refuses a scoped executor, which serves one customer only", async () => {
    env.SEO_ANALYSIS_EXECUTOR = {
      canUsePaidSearchData: true,
      canSchedule: true,
      coworkerId: WORKER,
      workspaceId: "w1",
      ownerId: "u1",
      organizationId: null,
    };

    expect((await claim(worker())).status).toBe(403);
    expect((await result(worker())).status).toBe(403);
    expect(claimSeoDerived).not.toHaveBeenCalled();
  });

  it("lets the global worker claim and post its result", async () => {
    const claimed = {
      claimId: CLAIM_ID,
      claimedUntil: "2026-11-30T08:30:00.000Z",
      input: fixture.input,
    };
    claimSeoDerived.mockResolvedValue(claimed);
    const response = await claim(worker());
    expect(response.status).toBe(200);
    // The claimId is a lease: no cache may hand it to another caller.
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ data: claimed });
    expect(claimSeoDerived).toHaveBeenCalledWith(TEST_VENDOR_ID, [
      "search_console",
    ]);
    const saved = await result(worker());
    expect(saved.status).toBe(200);
    expect(saved.headers.get("Cache-Control")).toBe("no-store");
    expect(recordSeoDerivedResult).toHaveBeenCalledWith(
      TEST_VENDOR_ID,
      CLAIM_ID,
      fixture.result,
    );
  });

  it("answers null with no claim", async () => {
    const response = await claim(worker());
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: null });
  });

  it("refuses a result that breaks the schema before the queue", async () => {
    const response = await result(worker(), {
      ...fixture.result,
      // seo-bot never proposes an edit: the schema allows only null.
      opportunities: [
        { ...fixture.result.opportunities[0], edit: "x" as never },
      ],
    });
    expect(response.status).toBe(422);
    expect(recordSeoDerivedResult).not.toHaveBeenCalled();
  });
});
