import { createMiddleware } from "hono/factory";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { errorHandler } from "@/helpers/error-handler";
import * as networkScopes from "@/lib/db/network-scope";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import type { AuthenticationContext } from "@/middleware/auth";
import { requireAdminAuthContext } from "@/middleware/auth";

const {
  claimCountMock,
  claimFindManyMock,
  prismaTransactionMock,
  refundReviewedClaimMock,
  resolveReviewedClaimMock,
  retryReviewedClaimMock,
  authContextState,
} = vi.hoisted(() => ({
  authContextState: {
    current: {
      actor: "user",
      userId: "user_admin",
      organizationId: null,
      role: "admin",
    } as AuthenticationContext,
  },
  claimCountMock: vi.fn(),
  claimFindManyMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  refundReviewedClaimMock: vi.fn(),
  resolveReviewedClaimMock: vi.fn(),
  retryReviewedClaimMock: vi.fn(),
}));

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  return {
    ...actual,
    authMiddleware: async (
      c: {
        json: (body: unknown, status: number) => unknown;
        set: (key: string, value: unknown) => void;
      },
      next: () => Promise<unknown>,
    ) => {
      c.set("isAuthenticated", true);
      c.set("authContext", authContextState.current);
      return await next();
    },
  };
});

vi.mock("@/lib/db/prisma", () => ({
  default: {
    taskPaymentClaim: {
      findMany: claimFindManyMock,
      count: claimCountMock,
    },
    $transaction: prismaTransactionMock,
  },
}));

vi.mock("@/services/task-payment-claim.service", () => ({
  refundReviewedTaskPaymentClaim: refundReviewedClaimMock,
  resolveReviewedTaskPaymentClaim: resolveReviewedClaimMock,
  retryReviewedTaskPaymentClaim: retryReviewedClaimMock,
}));

const { default: mountList } = await import("./get.js");
const { default: mountRefund } = await import("./[id]/refund/post.js");
const { default: mountResolve } = await import("./[id]/resolve/post.js");
const { default: mountRetry } = await import("./[id]/retry/post.js");

function createApp(role: string = "admin") {
  authContextState.current = {
    actor: "user",
    userId: "user_admin",
    organizationId: null,
    role,
  };

  const app = new OpenAPIHonoWithAuth();
  app.use(
    "*",
    createMiddleware(async (c, next) => {
      requireAdminAuthContext(c.var.authContext);
      await next();
    }),
  );
  app.onError(errorHandler);
  mountList(app);
  mountRefund(app);
  mountResolve(app);
  mountRetry(app);
  return app;
}

/** Mounts one handler WITHOUT the parent admin guard, to prove it guards itself. */
function createUnguardedApp(
  role: string,
  mount: (app: OpenAPIHonoWithAuth) => void,
) {
  authContextState.current = {
    actor: "user",
    userId: "user_member",
    organizationId: null,
    role,
  };

  const app = new OpenAPIHonoWithAuth();
  app.onError(errorHandler);
  mount(app);
  return app;
}

describe("admin task payment claim routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prismaTransactionMock.mockImplementation(
      async (queries: Promise<unknown>[]) => Promise.all(queries),
    );
  });

  it("lists claims requiring review", async () => {
    claimFindManyMock.mockResolvedValue([
      {
        id: "claim-1",
        createdAt: new Date("2026-08-04T09:00:00.000Z"),
        updatedAt: new Date("2026-08-04T10:00:00.000Z"),
        network: "Preprod",
        blockchainIdentifier: "chain-1",
        failureReason: "resolver unavailable",
        attemptCount: 8,
        lastAttemptAt: new Date("2026-08-04T10:00:00.000Z"),
        nextAttemptAt: new Date("2026-08-04T16:00:00.000Z"),
        reviewRequiredAt: new Date("2026-08-04T10:00:00.000Z"),
        taskEventId: "event-1",
        transactionId: "transaction-1",
        transaction: {
          user: {
            id: "user-1",
            name: "Ada Lovelace",
            email: "ada@example.com",
          },
        },
      },
    ]);
    claimCountMock.mockResolvedValue(1);

    const response = await createApp().request("/?limit=20");

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data).toEqual([
      expect.objectContaining({
        id: "claim-1",
        attemptCount: 8,
        user: { id: "user-1", name: "Ada Lovelace", email: "ada@example.com" },
      }),
    ]);
    expect(claimFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          network: "Preprod",
          reviewRequiredAt: { not: null },
        }),
      }),
    );
  });

  it.each([
    ["retry", retryReviewedClaimMock, true],
    [
      "resolve",
      resolveReviewedClaimMock,
      { status: "purchased", purchaseId: "stored" },
    ],
    [
      "refund",
      refundReviewedClaimMock,
      { status: "refunded", reason: "review", compensated: true },
    ],
  ] as const)(
    "passes the request's exact Mainnet scope to %s on split",
    async (action, recover, result) => {
      const layout = vi
        .spyOn(networkScopes, "networkUsesSharedSchema")
        .mockReturnValue(false);
      try {
        authContextState.current = {
          actor: "user",
          userId: "user_admin",
          organizationId: null,
          role: "admin",
        };
        let seen: networkScopes.NetworkScope | undefined;
        const app = new OpenAPIHonoWithAuth();
        app.use("*", async (c, next) => {
          seen = c.var.networkScope;
          await next();
        });
        app.onError(errorHandler);
        ({ retry: mountRetry, resolve: mountResolve, refund: mountRefund })[
          action
        ](app);
        recover.mockResolvedValue(result);
        const res = await app.request("/claim-1/" + action, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "X-Sokosumi-Network": "mainnet",
          },
          body: JSON.stringify({ reason: "review" }),
        });
        expect(res.status).toBe(200);
        expect(seen?.network).toBe("mainnet");
        expect(recover.mock.calls[0][0]).toBe(seen);
      } finally {
        layout.mockRestore();
      }
    },
  );

  it("schedules a reviewed claim for a fresh retry", async () => {
    retryReviewedClaimMock.mockResolvedValue(true);

    const response = await createApp().request("/claim-1/retry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Payment node recovered" }),
    });

    expect(response.status).toBe(200);
    expect(retryReviewedClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      {
        claimId: "claim-1",
        operatorId: "user_admin",
        reason: "Payment node recovered",
      },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { status: "retry_scheduled" },
    });
  });

  it("keeps the retry handler admin-only without its parent router guard", async () => {
    const response = await createUnguardedApp("member", mountRetry).request(
      "/claim-1/retry",
      // Valid body on purpose: `body.required` makes validation run before the
      // handler, so a bodyless request would 422 and never exercise the guard.
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "should not reach the service" }),
      },
    );

    expect(response.status).toBe(403);
    expect(retryReviewedClaimMock).not.toHaveBeenCalled();
  });

  it("keeps the resolve handler admin-only without its parent router guard", async () => {
    const response = await createUnguardedApp("member", mountResolve).request(
      "/claim-1/resolve",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "should not reach the service" }),
      },
    );

    expect(response.status).toBe(403);
    expect(resolveReviewedClaimMock).not.toHaveBeenCalled();
  });

  it("keeps the list handler admin-only without its parent router guard", async () => {
    const response = await createUnguardedApp("member", mountList).request("/");

    expect(response.status).toBe(403);
    expect(claimFindManyMock).not.toHaveBeenCalled();
  });

  it("runs resolve-only recovery for a reviewed claim", async () => {
    resolveReviewedClaimMock.mockResolvedValue({
      status: "purchased",
      purchaseId: "purchase-1",
    });

    const response = await createApp().request("/claim-1/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Confirmed on chain" }),
    });

    expect(response.status).toBe(200);
    expect(resolveReviewedClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      {
        claimId: "claim-1",
        operatorId: "user_admin",
        reason: "Confirmed on chain",
      },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { status: "purchased", purchaseId: "purchase-1" },
    });
  });

  it("refunds a reviewed claim with an operator reason", async () => {
    refundReviewedClaimMock.mockResolvedValue({
      status: "refunded",
      reason: "Administrator user_admin refunded claim: invalid payload",
      compensated: true,
    });

    const response = await createApp().request("/claim-1/refund", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "invalid payload" }),
    });

    expect(response.status).toBe(200);
    expect(refundReviewedClaimMock).toHaveBeenCalledWith(
      expect.objectContaining({ network: "mainnet" }),
      {
        claimId: "claim-1",
        operatorId: "user_admin",
        reason: "invalid payload",
      },
    );
    await expect(response.json()).resolves.toMatchObject({
      data: { status: "refunded", compensated: true },
    });
  });

  it("rejects a reviewed claim refund without an operator reason", async () => {
    const response = await createApp().request("/claim-1/refund", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "  " }),
    });

    expect(response.status).toBe(422);
    expect(refundReviewedClaimMock).not.toHaveBeenCalled();
  });

  it("rejects a claim that is not available for reviewed refund", async () => {
    refundReviewedClaimMock.mockResolvedValue({ status: "skipped" });

    const response = await createApp().request("/claim-1/refund", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reason: "invalid payload" }),
    });

    expect(response.status).toBe(409);
  });

  it.each(["retry", "resolve", "refund"])(
    "rejects %s without a JSON body before it reaches recovery",
    async (action) => {
      const response = await createApp().request("/claim-1/" + action, {
        method: "POST",
      });
      expect(response.status).toBe(422);
      expect(retryReviewedClaimMock).not.toHaveBeenCalled();
      expect(resolveReviewedClaimMock).not.toHaveBeenCalled();
      expect(refundReviewedClaimMock).not.toHaveBeenCalled();
    },
  );

  it("rejects non-admin users", async () => {
    const response = await createApp("member").request("/");

    expect(response.status).toBe(403);
    expect(claimFindManyMock).not.toHaveBeenCalled();
  });
});
