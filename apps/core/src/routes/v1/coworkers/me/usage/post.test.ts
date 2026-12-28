import { VendorTrustTier } from "@sokosumi/database";
import { configureSqlTables } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { requireAssignedOrganizationSeat } from "@/helpers/organization-assigned-seat";
import { coreEvlogMiddleware } from "@/lib/evlog";
import { OpenAPIHonoWithAuth } from "@/lib/hono";
import {
  expectBackgroundProbe,
  probeBackgroundFailure,
} from "@/test/background-probe";
import { TEST_VENDOR_ID } from "@/test-fixtures/vendor.js";

import mountPostCoworkerMeUsage from "./post";

vi.mock("@/middleware/auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/middleware/auth")>();
  const { stubAuthMiddleware } = await import(
    "@/test-fixtures/auth-middleware"
  );
  return { ...actual, authMiddleware: stubAuthMiddleware };
});

const {
  assertCoworkerUserContextBindingMock,
  prepareConsumptionMock,
  prismaTransactionMock,
  recordSpendMock,
  requireCoworkerCapabilityMock,
  waitUntilCapturedPromises,
} = vi.hoisted(() => ({
  assertCoworkerUserContextBindingMock: vi.fn(),
  prepareConsumptionMock: vi.fn(),
  recordSpendMock: vi.fn(),
  prismaTransactionMock: vi.fn(),
  requireCoworkerCapabilityMock: vi.fn(),
  waitUntilCapturedPromises: [] as Promise<unknown>[],
}));

/** Whether this test's deployment has Preprod on. */
const preprod = vi.hoisted(() => ({ on: false }));
vi.mock("@/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/config/env")>();
  return {
    ...actual,
    getEnv: () => ({
      ...actual.getEnv(),
      NETWORK_PREPROD_ENABLED: preprod.on,
    }),
  };
});

const notifyLowBalanceAfterChargeMock = vi.fn();

vi.mock("@/helpers/billing-notifications", () => ({
  notifyLowBalanceAfterCharge: (...args: unknown[]) =>
    notifyLowBalanceAfterChargeMock(...args),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: vi.fn((promise: Promise<unknown>) => {
    waitUntilCapturedPromises.push(promise);
  }),
}));

vi.mock("@sokosumi/database/repositories", async (importOriginal) => ({
  InsufficientBalanceError: (
    await importOriginal<typeof import("@sokosumi/database/repositories")>()
  ).InsufficientBalanceError,
  creditBucketRepository: {
    prepareConsumption: prepareConsumptionMock,
    recordSpend: recordSpendMock,
  },
}));

vi.mock("@/helpers/access-control", () => ({
  requireCoworkerCapability: requireCoworkerCapabilityMock,
}));

vi.mock("@/helpers/coworker-user-context-binding", () => ({
  assertCoworkerUserContextBinding: assertCoworkerUserContextBindingMock,
}));

vi.mock("@/helpers/organization-assigned-seat", () => ({
  requireAssignedOrganizationSeat: vi.fn(),
}));

vi.mock("@/lib/db/prisma", () => ({
  default: {
    $transaction: prismaTransactionMock,
  },
}));

/** A layout with Preprod on, so its SQL may name its schema. */
const PREPROD_ON_LAYOUT = {
  shared: "shared",
  mainnet: "mainnet",
  preprod: "preprod",
  preprodOn: true,
};

const COWORKER_ID = "cow_123";
const TARGET_USER_ID = "user_456";
const ORGANIZATION_ID = "org_123";

interface UsageRecord {
  id: string;
  createdAt: Date;
  updatedAt: Date;
  idempotencyKey: string;
  referenceId: string | null;
  coworkerId: string;
  userId: string;
  organizationId: string | null;
  cents: bigint;
  transactionId: string;
}

interface TransactionMock {
  member: {
    findUnique: ReturnType<typeof vi.fn>;
  };
  /** The usage row's raw SQL: its lookup, then its insert. */
  $queryRaw: ReturnType<typeof vi.fn>;
}

/**
 * The route's raw SQL on the usage table, in the order it sends it: the
 * lookup of the key, then the insert of the new row, each answering rows.
 */
function usageQueries(...answers: (UsageRecord | null)[]) {
  const queries = vi.fn();
  for (const answer of answers)
    queries.mockResolvedValueOnce(answer ? [answer] : []);
  return queries;
}

function createUsage(overrides: Partial<UsageRecord> = {}): UsageRecord {
  return {
    id: "usage_123",
    createdAt: new Date("2026-02-20T09:00:00.000Z"),
    updatedAt: new Date("2026-02-20T09:00:00.000Z"),
    idempotencyKey: "usage_456",
    referenceId: null,
    coworkerId: COWORKER_ID,
    userId: TARGET_USER_ID,
    organizationId: ORGANIZATION_ID,
    cents: 25000000000n,
    transactionId: "txn_123",
    ...overrides,
  };
}

function createApp(
  options: { evlog?: boolean; trustTier?: VendorTrustTier } = {},
) {
  const app = new OpenAPIHonoWithAuth();
  if (options.evlog) app.use("*", coreEvlogMiddleware());

  app.use("*", async (c, next) => {
    c.set("isAuthenticated", true);
    c.set("authContext", {
      actor: "coworker",
      coworkerId: COWORKER_ID,
      vendorId: TEST_VENDOR_ID,
      trustTier: options.trustTier ?? VendorTrustTier.FIRST_PARTY,
    });

    return await next();
  });

  mountPostCoworkerMeUsage(app);

  return app;
}

function mockTransaction(tx: TransactionMock) {
  const mutableTx = tx as TransactionMock & {
    workspace?: { findFirst: ReturnType<typeof vi.fn> };
  };
  mutableTx.workspace ??= {
    findFirst: vi.fn().mockResolvedValue({ id: "ws_123" }),
  };
  prismaTransactionMock.mockImplementation(async (callback) => {
    return await callback(mutableTx);
  });
}

describe("POST /me/usage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    waitUntilCapturedPromises.length = 0;
    notifyLowBalanceAfterChargeMock.mockResolvedValue(undefined);
    requireCoworkerCapabilityMock.mockResolvedValue(undefined);
    vi.mocked(requireAssignedOrganizationSeat).mockResolvedValue(undefined);
    assertCoworkerUserContextBindingMock.mockResolvedValue(undefined);
    recordSpendMock.mockResolvedValue("txn_123");
    preprod.on = false;
  });

  describe("usage that names Preprod", () => {
    const flag = (preprodEnabled: boolean) =>
      vi.fn().mockResolvedValue({ preprodEnabled });

    function usageTransaction(access: {
      user?: ReturnType<typeof vi.fn>;
      organization?: ReturnType<typeof vi.fn>;
    }) {
      const tx = {
        member: {
          findUnique: vi.fn().mockResolvedValue({ userId: TARGET_USER_ID }),
        },
        // Preprod is on: the key is also looked up on the other Network.
        $queryRaw: usageQueries(null, null, createUsage()),
        user: { findUnique: access.user ?? vi.fn() },
        organization: { findUnique: access.organization ?? vi.fn() },
      };
      mockTransaction(tx);
      prepareConsumptionMock.mockResolvedValue([
        { bucketId: "bucket_123", amount: 25000000000n },
      ]);
      return tx;
    }

    const post = (organizationId: string | null) =>
      createApp().request("http://localhost/me/usage", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sokosumi-Network": "preprod",
        },
        body: JSON.stringify({
          idempotencyKey: "usage_456",
          credits: 2.5,
          userId: TARGET_USER_ID,
          organizationId,
        }),
      });

    it("is refused while Preprod is off, before any credit is read", async () => {
      usageTransaction({});

      const response = await post(null);

      // This app has no error handler: the refusal's message is the body.
      expect(response.status).toBe(403);
      expect(await response.text()).toBe("Preprod is switched off");
      expect(prepareConsumptionMock).not.toHaveBeenCalled();
      expect(recordSpendMock).not.toHaveBeenCalled();
    });

    it("is refused to a billed user without Preprod access, before any credit is read", async () => {
      preprod.on = true;
      onTestFinished(configureSqlTables(PREPROD_ON_LAYOUT));
      const tx = usageTransaction({ user: flag(false) });

      const response = await post(null);

      expect(response.status).toBe(403);
      expect(await response.text()).toBe(
        "The billed workspace has no Preprod access",
      );
      expect(tx.user.findUnique).toHaveBeenCalledWith({
        where: { id: TARGET_USER_ID },
        select: { preprodEnabled: true },
      });
      expect(prepareConsumptionMock).not.toHaveBeenCalled();
      expect(recordSpendMock).not.toHaveBeenCalled();
    });

    it("records the usage on Preprod at its price, taking no credits, when the billed Organization has access, whatever its member's flag", async () => {
      preprod.on = true;
      onTestFinished(configureSqlTables(PREPROD_ON_LAYOUT));
      const tx = usageTransaction({ organization: flag(true) });

      const response = await post(ORGANIZATION_ID);

      expect(response.status).toBe(201);
      expect(tx.organization.findUnique).toHaveBeenCalledWith({
        where: { id: ORGANIZATION_ID },
        select: { preprodEnabled: true },
      });
      expect(tx.user.findUnique).not.toHaveBeenCalled();
      // Preprod costs no credits: no bucket is chosen, the price is recorded.
      expect(prepareConsumptionMock).not.toHaveBeenCalled();
      expect(recordSpendMock).toHaveBeenCalledExactlyOnceWith(
        "preprod",
        expect.objectContaining({ consumptions: [] }),
        tx,
      );
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("returns 403 coworker_billing_not_allowed with zero debits for THIRD_PARTY coworkers", async () => {
    const app = createApp({ trustTier: VendorTrustTier.THIRD_PARTY });

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_tp_blocked",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(403);
    expect(await response.text()).toContain(
      "Direct self-reported credit billing",
    );
    expect(prismaTransactionMock).not.toHaveBeenCalled();
    expect(recordSpendMock).not.toHaveBeenCalled();
  });

  it("returns 400 when userId is missing", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_missing_user",
        credits: 2.5,
      }),
    });

    expect(response.status).toBe(422);
    expect(prismaTransactionMock).not.toHaveBeenCalled();
  });

  it("returns 400 when organizationId is missing", async () => {
    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_missing_org",
        credits: 2.5,
        userId: TARGET_USER_ID,
      }),
    });

    expect(response.status).toBe(422);
    expect(prismaTransactionMock).not.toHaveBeenCalled();
  });

  it("creates usage and bills the request userId once the coworker is bound to them", async () => {
    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue({
          userId: TARGET_USER_ID,
        }),
      },
      $queryRaw: usageQueries(null, createUsage({ userId: TARGET_USER_ID })),
    };

    mockTransaction(tx);
    prepareConsumptionMock.mockResolvedValue([
      { bucketId: "bucket_123", amount: 25000000000n },
    ]);

    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_456",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(201);
    expect(assertCoworkerUserContextBindingMock).toHaveBeenCalledWith(
      {
        actor: "coworker",
        coworkerId: COWORKER_ID,
        vendorId: TEST_VENDOR_ID,
        trustTier: VendorTrustTier.FIRST_PARTY,
      },
      { userId: TARGET_USER_ID, organizationId: ORGANIZATION_ID },
      tx,
    );
    expect(
      assertCoworkerUserContextBindingMock.mock.invocationCallOrder[0],
    ).toBeLessThan(
      prepareConsumptionMock.mock.invocationCallOrder[0] ?? -Infinity,
    );
    expect(prepareConsumptionMock).toHaveBeenCalledTimes(1);
    expect(prepareConsumptionMock.mock.calls[0]?.[0]).toBe("mainnet");
    expect(prepareConsumptionMock.mock.calls[0]?.[1]).toBe(TARGET_USER_ID);
    expect(prepareConsumptionMock.mock.calls[0]?.[2]).toBe(ORGANIZATION_ID);
    expect(typeof prepareConsumptionMock.mock.calls[0]?.[3]).toBe("bigint");
    // The pool only: a usage never draws a Project's credits, so the history
    // never has to name a Project from its consumptions.
    expect(prepareConsumptionMock.mock.calls[0]?.[5]).toEqual({
      projectId: null,
    });
    expect(recordSpendMock).toHaveBeenCalledWith(
      "mainnet",
      {
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
        cents: 25000000000n,
        consumptions: [{ bucketId: "bucket_123", amount: 25000000000n }],
        createdAt: expect.any(Date),
        coworkerId: COWORKER_ID,
        workspaceId: "ws_123",
        taskId: null,
      },
      tx,
    );
    // The lookup, then the insert, which bills the request's user.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.$queryRaw.mock.calls[1]).toContain(TARGET_USER_ID);

    const body = await response.json();
    expect(body.data.userId).toBe(TARGET_USER_ID);
    expect(waitUntilCapturedPromises).toHaveLength(1);
    await waitUntilCapturedPromises[0];
    expect(notifyLowBalanceAfterChargeMock).toHaveBeenCalledWith(
      {
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      },
      expect.objectContaining({ network: "mainnet" }),
    );
  });

  it("checks the balance as background work, so a failure inside it is not put on the request's event", async () => {
    expectBackgroundProbe("notifyLowBalanceAfterCharge");
    notifyLowBalanceAfterChargeMock.mockImplementationOnce(async () =>
      probeBackgroundFailure("notifyLowBalanceAfterCharge"),
    );
    mockTransaction({
      member: {
        findUnique: vi.fn().mockResolvedValue({ userId: TARGET_USER_ID }),
      },
      $queryRaw: usageQueries(null, createUsage({ userId: TARGET_USER_ID })),
    });
    prepareConsumptionMock.mockResolvedValue([
      { bucketId: "bucket_123", amount: 25000000000n },
    ]);

    const response = await createApp({ evlog: true }).request(
      "http://localhost/me/usage",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idempotencyKey: "usage_probe",
          credits: 2.5,
          userId: TARGET_USER_ID,
          organizationId: ORGANIZATION_ID,
        }),
      },
    );
    await Promise.all(waitUntilCapturedPromises);

    expect(response.status).toBe(201);
  });

  it("returns 403 and debits nothing when the coworker is not bound to the user", async () => {
    assertCoworkerUserContextBindingMock.mockRejectedValueOnce(
      new HTTPException(403, {
        message:
          "Coworker cannot act as this user without a granted workspace access or assigned task relationship",
      }),
    );

    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue({
          userId: TARGET_USER_ID,
        }),
      },
      $queryRaw: usageQueries(null),
    };
    mockTransaction(tx);

    const app = createApp();
    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_unbound",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(403);
    expect(prepareConsumptionMock).not.toHaveBeenCalled();
    expect(recordSpendMock).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(waitUntilCapturedPromises).toHaveLength(0);
  });

  it("returns 403 when the member has no assigned organization seat", async () => {
    vi.mocked(requireAssignedOrganizationSeat).mockRejectedValueOnce(
      new HTTPException(403, {
        message: "An assigned seat is required to use this organization",
        cause: { kind: CORE_API_ERROR_KINDS.ORGANIZATION_SEAT_REQUIRED },
      }),
    );

    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue({
          userId: TARGET_USER_ID,
        }),
      },
      $queryRaw: usageQueries(null),
    };
    mockTransaction(tx);

    const app = createApp();
    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_unseated",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(403);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prepareConsumptionMock).not.toHaveBeenCalled();
  });

  it("returns 403 when tasks capability is unavailable", async () => {
    requireCoworkerCapabilityMock.mockRejectedValue(
      new HTTPException(403, {
        message: "Coworker is not allowed to use tasks",
      }),
    );

    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_missing_capability",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(403);
    expect(prismaTransactionMock).not.toHaveBeenCalled();
  });

  it("returns 409 when idempotency key is reused with a different userId", async () => {
    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue({
          userId: TARGET_USER_ID,
        }),
      },
      $queryRaw: usageQueries(createUsage({ userId: "user_original" })),
    };

    mockTransaction(tx);

    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_456",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(409);
    expect(recordSpendMock).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("returns 409 when idempotency key is reused with a different organizationId", async () => {
    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue({
          userId: TARGET_USER_ID,
        }),
      },
      $queryRaw: usageQueries(
        createUsage({
          userId: TARGET_USER_ID,
          organizationId: "org_original",
        }),
      ),
    };

    mockTransaction(tx);

    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_456",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(409);
    expect(recordSpendMock).not.toHaveBeenCalled();
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
  });

  it("replays existing usage even when membership no longer exists", async () => {
    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      $queryRaw: usageQueries(
        createUsage({
          userId: TARGET_USER_ID,
          organizationId: ORGANIZATION_ID,
        }),
      ),
    };

    mockTransaction(tx);

    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_456",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(200);
    // The lookup only: no insert.
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.member.findUnique).not.toHaveBeenCalled();
    expect(assertCoworkerUserContextBindingMock).not.toHaveBeenCalled();
    expect(recordSpendMock).not.toHaveBeenCalled();
    expect(prepareConsumptionMock).not.toHaveBeenCalled();
    expect(waitUntilCapturedPromises).toHaveLength(0);
    expect(notifyLowBalanceAfterChargeMock).not.toHaveBeenCalled();
  });

  it("returns 400 when user is not a member of the provided organization", async () => {
    const tx: TransactionMock = {
      member: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
      $queryRaw: usageQueries(null),
    };

    mockTransaction(tx);

    const app = createApp();

    const response = await app.request("http://localhost/me/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        idempotencyKey: "usage_456",
        credits: 2.5,
        userId: TARGET_USER_ID,
        organizationId: ORGANIZATION_ID,
      }),
    });

    expect(response.status).toBe(400);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.member.findUnique).toHaveBeenCalledTimes(1);
    expect(assertCoworkerUserContextBindingMock).not.toHaveBeenCalled();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      tx.member.findUnique.mock.invocationCallOrder[0] ?? Infinity,
    );
    expect(recordSpendMock).not.toHaveBeenCalled();
  });
});
