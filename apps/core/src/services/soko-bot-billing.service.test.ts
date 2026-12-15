import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  balanceMock,
  botFindUniqueMock,
  freeHiringMock,
  subscribedMock,
  hasSeatMock,
  getEnvMock,
  poolBalanceMock,
  postNoticeMock,
  prepareConsumptionMock,
  usageCreateMock,
  usageFindManyMock,
  usageFindUniqueMock,
  turnFindFirstMock,
  turnFindManyMock,
  recordSpendMock,
  dailyCapMock,
  atCheckoutMock,
  runtimeEventMock,
  emailThreadForTurnMock,
  threadFindUniqueMock,
  turnFindUniqueMock,
  turnCountMock,
} = vi.hoisted(() => ({
  turnCountMock: vi.fn(),
  emailThreadForTurnMock: vi.fn(),
  threadFindUniqueMock: vi.fn(),
  turnFindUniqueMock: vi.fn(),
  balanceMock: vi.fn(),
  atCheckoutMock: vi.fn(),
  runtimeEventMock: vi.fn(),
  botFindUniqueMock: vi.fn(),
  freeHiringMock: vi.fn(),
  subscribedMock: vi.fn(),
  hasSeatMock: vi.fn(),
  postNoticeMock: vi.fn(),
  getEnvMock: vi.fn(),
  poolBalanceMock: vi.fn(),
  prepareConsumptionMock: vi.fn(),
  usageCreateMock: vi.fn(),
  usageFindManyMock: vi.fn(),
  usageFindUniqueMock: vi.fn(),
  turnFindFirstMock: vi.fn(),
  turnFindManyMock: vi.fn(),
  recordSpendMock: vi.fn(),
  dailyCapMock: vi.fn(),
}));
/** The transaction `serializableTransaction` last opened. */
const opened = vi.hoisted(() => ({ tx: undefined as unknown }));

vi.mock("@/config/env", () => ({ getEnv: getEnvMock }));
vi.mock("@/lib/soko-bot/daily-credit-cap", () => ({
  dailyCreditCapRefusalNow: dailyCapMock,
}));
vi.mock("@/lib/db/prisma", () => ({
  networkPrisma: () => ({
    sokoBotUsage: {
      findMany: usageFindManyMock,
      findUnique: usageFindUniqueMock,
    },
  }),
  default: {
    sokoBot: { findUnique: botFindUniqueMock },
    sokoBotUsage: {
      findMany: usageFindManyMock,
      findUnique: usageFindUniqueMock,
    },
    sokoBotTurn: {
      findFirst: turnFindFirstMock,
      findMany: turnFindManyMock,
      count: turnCountMock,
    },
    cusoEmailThread: { findUnique: threadFindUniqueMock },
  },
}));
vi.mock("@/services/cuso-email-reply.service", () => ({
  cusoEmailThreadForTurn: emailThreadForTurnMock,
}));
vi.mock("@/lib/db/transaction", () => ({
  serializableTransaction: (run: (tx: unknown) => unknown) => {
    opened.tx = transactionClient();
    return run(opened.tx);
  },
}));
vi.mock("@/services/cmo-billing.service", () => ({
  isCusoInFreeHiring: freeHiringMock,
  cmoSubscriptionAllowsWork: subscribedMock,
  isCmoAtCheckout: atCheckoutMock,
}));
vi.mock("@/services/soko-bot-chat.service", () => ({
  postSokoBotOwnerNotice: postNoticeMock,
}));
vi.mock("@sokosumi/database/helpers", () => ({
  hasAssignedOrganizationSeat: hasSeatMock,
}));
vi.mock("@sokosumi/database/repositories", async (importOriginal) => ({
  InsufficientBalanceError: (
    await importOriginal<typeof import("@sokosumi/database/repositories")>()
  ).InsufficientBalanceError,
  creditBucketRepository: {
    // The charge reads the balance of a named Network, through `spend`.
    getNetworkBalance: (network: string, ...rest: unknown[]) =>
      network === "mainnet"
        ? balanceMock(network, ...rest)
        : Promise.reject(new Error(`Not Mainnet: ${network}`)),
    getOrganizationPoolBalance: poolBalanceMock,
    prepareConsumption: prepareConsumptionMock,
    recordSpend: recordSpendMock,
  },
}));

import { CMO_SOKO_BOT_VERSION_IDS } from "@sokosumi/soko-bot";
import { convertCreditsToCents } from "@sokosumi/utils";
import { createNetworkScope } from "@/lib/db/network-scope";

import {
  notifySokoBotOutOfCredits,
  recordSokoBotCheckUsage,
  recordSokoBotTurnUsage,
  requireCmoCheckoutReplyLeft,
  requireSokoBotTurnFunding,
  SokoBotBillingAccessError,
  sokoBotIdsOutOfCredits,
  sokoBotPayerKey,
  sokoBotUsageCents,
} from "@/services/soko-bot-billing.service";

const SOKO_BOT_ID = "01960001-0001-7001-8001-000000000001";

/** The debit was written once, on `tx`: the caller's open transaction. */
function expectDebitOn(tx: unknown) {
  expect(recordSpendMock).toHaveBeenCalledTimes(1);
  expect(recordSpendMock.mock.calls[0]?.[2]).toBe(tx);
}

function transactionClient() {
  return {
    sokoBot: { findUnique: botFindUniqueMock },
    sokoBotRuntimeEvent: { findFirst: runtimeEventMock },
    sokoBotTurn: { findUnique: turnFindUniqueMock, count: turnCountMock },
    cusoEmailThread: { findUnique: threadFindUniqueMock },
    $queryRaw: async () => {
      const existing = await usageFindUniqueMock();
      return existing ? [existing] : [];
    },
    $executeRaw: usageCreateMock,
  };
}

describe("Soko Bot billing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dailyCapMock.mockResolvedValue(null);
    getEnvMock.mockReturnValue({
      SOKO_BOT_CREDITS_PER_USD: 100,
      SOKO_BOT_MIN_TURN_CREDITS: 0.1,
    });
    turnFindFirstMock.mockResolvedValue(null);
    turnFindManyMock.mockResolvedValue([]);
    usageFindManyMock.mockResolvedValue([]);
    botFindUniqueMock.mockResolvedValue({
      workspace: { organizationId: null },
    });
  });

  it("maps runtime USD usage to configured credits with a minimum", () => {
    expect(sokoBotUsageCents(500n)).toBe(convertCreditsToCents(0.1));
    expect(sokoBotUsageCents(2_000_000n)).toBe(convertCreditsToCents(200));
    expect(sokoBotUsageCents(0n)).toBe(0n);
  });

  it("bills the minimum for a turn that spent tokens but reported no cost", () => {
    // Otherwise such a turn is free and never reaches the credit history.
    expect(sokoBotUsageCents(0n, true)).toBe(convertCreditsToCents(0.1));
    expect(sokoBotUsageCents(0n, false)).toBe(0n);
  });

  it("refuses a turn once the bot's daily credit limit is used up", async () => {
    balanceMock.mockResolvedValue(convertCreditsToCents(50));
    dailyCapMock.mockResolvedValue("This Soko Bot's daily credit limit is 10");
    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).rejects.toMatchObject({ reason: "daily_cap" });
    expect(dailyCapMock).toHaveBeenCalledWith(SOKO_BOT_ID, 0n);
  });

  it("lets a free user start a turn with enough personal credits", async () => {
    balanceMock.mockResolvedValue(0n);
    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).rejects.toThrow("Insufficient personal credits");

    balanceMock.mockResolvedValue(convertCreditsToCents(1));
    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).resolves.toBeUndefined();
  });

  it("requires enough balance for the most expensive of the last three completed turns", async () => {
    balanceMock.mockResolvedValue(convertCreditsToCents(50));
    turnFindManyMock.mockResolvedValue([
      { id: "turn_3" },
      { id: "turn_2" },
      { id: "turn_1" },
    ]);
    usageFindManyMock.mockResolvedValue([
      { referenceId: "turn_3", cents: convertCreditsToCents(75) },
      { referenceId: "turn_2", cents: convertCreditsToCents(20) },
      { referenceId: "turn_1", cents: convertCreditsToCents(10) },
    ]);

    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).rejects.toThrow("Insufficient personal credits");
    expect(turnFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({ take: 3 }),
    );
    // Background runs are not the yardstick for a chat reply.
    expect(turnFindManyMock.mock.calls[0]?.[0].where).toMatchObject({
      parentTurnId: null,
    });

    balanceMock.mockResolvedValue(convertCreditsToCents(75));
    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).resolves.toBeUndefined();
  });

  it("blocks another turn until balance covers the prior unpaid remainder", async () => {
    balanceMock.mockResolvedValue(convertCreditsToCents(94));
    turnFindFirstMock.mockResolvedValue({
      id: "turn_shortfall",
      costUsdMicros: 1_000_000n,
    });
    usageFindUniqueMock.mockResolvedValue({
      cents: convertCreditsToCents(5),
    });

    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).rejects.toBeInstanceOf(SokoBotBillingAccessError);

    balanceMock.mockResolvedValue(convertCreditsToCents(95));
    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).resolves.toBeUndefined();
  });

  it("records one idempotent personal credit charge per turn", async () => {
    const expected = convertCreditsToCents(100);
    usageFindUniqueMock.mockResolvedValue(null);
    balanceMock.mockResolvedValue(expected);
    prepareConsumptionMock.mockResolvedValue([
      { bucketId: "bucket_1", amount: expected },
    ]);
    recordSpendMock.mockResolvedValue("transaction_1");
    usageCreateMock.mockResolvedValue({ id: "usage_1" });
    const tx = transactionClient();

    const result = await recordSokoBotTurnUsage(
      {
        turnId: "turn_1",
        sokoBotId: "01960001-0001-7001-8001-000000000001",
        userId: "user_1",
        costUsdMicros: 1_000_000n,
      },
      tx as never,
      createNetworkScope("mainnet"),
    );

    expect(result).toEqual({
      chargedCents: expected,
      expectedCents: expected,
      shortfall: false,
      organizationId: null,
      cusoProjectId: null,
    });
    expect(recordSpendMock).toHaveBeenCalledWith(
      "mainnet",
      expect.objectContaining({
        cents: expected,
        organizationId: null,
        userId: "user_1",
      }),
      expect.anything(),
    );
    expectDebitOn(tx);
    expect(usageCreateMock.mock.calls[0]?.[3].values).toEqual([
      expect.any(String),
      expect.any(Date),
      expect.any(Date),
      "soko-bot-turn:turn_1",
      "turn_1",
      SOKO_BOT_ID,
      "user_1",
      null,
      expected,
      "transaction_1",
    ]);
  });

  it("returns existing charge and reports a metering shortfall", async () => {
    const charged = convertCreditsToCents(5);
    usageFindUniqueMock.mockResolvedValue({
      cents: charged,
      organizationId: "org_1",
    });

    const result = await recordSokoBotTurnUsage(
      {
        turnId: "turn_1",
        sokoBotId: "01960001-0001-7001-8001-000000000001",
        userId: "user_1",
        costUsdMicros: 1_000_000n,
      },
      transactionClient() as never,
      createNetworkScope("mainnet"),
    );

    expect(result).toEqual({
      chargedCents: charged,
      expectedCents: convertCreditsToCents(100),
      shortfall: true,
      organizationId: "org_1",
      cusoProjectId: null,
    });
    expect(recordSpendMock).not.toHaveBeenCalled();
  });

  it("charges a check outside a turn its metered cost, without the turn minimum", async () => {
    const expected = convertCreditsToCents(0.01);
    botFindUniqueMock.mockResolvedValue({
      userId: "user_1",
      workspace: { organizationId: null },
    });
    usageFindUniqueMock.mockResolvedValue(null);
    balanceMock.mockResolvedValue(convertCreditsToCents(100));
    prepareConsumptionMock.mockResolvedValue([
      { bucketId: "bucket_1", amount: expected },
    ]);
    recordSpendMock.mockResolvedValue("transaction_1");

    const result = await recordSokoBotCheckUsage({
      sokoBotId: SOKO_BOT_ID,
      key: "cmo-pillars:v1:1",
      costUsd: 0.0001,
    });

    expect(result.chargedCents).toBe(expected);
    expectDebitOn(opened.tx);
    expect(usageCreateMock.mock.calls[0]?.[3].values).toEqual([
      expect.any(String),
      expect.any(Date),
      expect.any(Date),
      "cmo-pillars:v1:1",
      null,
      SOKO_BOT_ID,
      "user_1",
      null,
      expected,
      "transaction_1",
    ]);
  });

  describe("in an organization workspace", () => {
    beforeEach(() => {
      botFindUniqueMock.mockResolvedValue({
        workspace: { organizationId: "org_1" },
      });
    });

    it("charges the organization's credits", async () => {
      const expected = convertCreditsToCents(100);
      usageFindUniqueMock.mockResolvedValue(null);
      balanceMock.mockResolvedValue(expected);
      prepareConsumptionMock.mockResolvedValue([
        { bucketId: "bucket_org", amount: expected },
      ]);
      recordSpendMock.mockResolvedValue("transaction_1");
      const tx = transactionClient();

      const result = await recordSokoBotTurnUsage(
        {
          turnId: "turn_1",
          sokoBotId: SOKO_BOT_ID,
          userId: "user_1",
          costUsdMicros: 1_000_000n,
        },
        tx as never,
        createNetworkScope("mainnet"),
      );

      // The wallet it drew on, so the low-balance check reads the same one.
      expect(result.organizationId).toBe("org_1");
      expect(balanceMock).toHaveBeenCalledWith(
        "mainnet",
        "user_1",
        "org_1",
        expect.anything(),
        { projectId: null },
      );
      expect(prepareConsumptionMock).toHaveBeenCalledWith(
        "mainnet",
        "user_1",
        "org_1",
        expected,
        expect.anything(),
        { projectId: null },
      );
      expect(recordSpendMock).toHaveBeenCalledWith(
        "mainnet",
        expect.objectContaining({ organizationId: "org_1" }),
        expect.anything(),
      );
      expectDebitOn(tx);
      expect(usageCreateMock.mock.calls[0]?.[3].values).toEqual(
        expect.arrayContaining(["org_1"]),
      );
    });

    it("lets the organization's balance cover a prior unpaid remainder", async () => {
      turnFindFirstMock.mockResolvedValue({
        id: "turn_shortfall",
        costUsdMicros: 1_000_000n,
      });
      usageFindUniqueMock.mockResolvedValue({
        cents: convertCreditsToCents(5),
      });
      balanceMock.mockImplementation(
        async (
          _network: string,
          _userId: string,
          organizationId: string | null,
        ) => (organizationId === "org_1" ? convertCreditsToCents(500) : 0n),
      );

      await expect(
        requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
      ).resolves.toBeUndefined();

      balanceMock.mockResolvedValue(convertCreditsToCents(10));
      await expect(
        requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
      ).rejects.toThrow("Insufficient organization credits to cover");
    });
  });

  it("names the payer in a pause notice keyed to the day", async () => {
    const now = new Date("2026-10-01T09:00:00.000Z");
    botFindUniqueMock.mockResolvedValue({
      workspace: { organization: { name: "utxo AG" } },
    });
    await notifySokoBotOutOfCredits(SOKO_BOT_ID, now);
    expect(postNoticeMock).toHaveBeenLastCalledWith({
      sokoBotId: SOKO_BOT_ID,
      content: "I'm paused: utxo AG is out of credits.",
      key: `out-of-credits:${SOKO_BOT_ID}:2026-10-01`,
    });

    botFindUniqueMock.mockResolvedValue({ workspace: { organization: null } });
    await notifySokoBotOutOfCredits(SOKO_BOT_ID, now);
    expect(postNoticeMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        content: "I'm paused: you're out of credits.",
      }),
    );
  });

  describe("for a shared bot", () => {
    beforeEach(() => {
      botFindUniqueMock.mockResolvedValue({
        userId: null,
        workspace: {
          organizationId: "org_1",
          organization: { name: "utxo AG" },
        },
      });
    });

    it("keys the payer to the organization alone", () => {
      expect(sokoBotPayerKey({ userId: null, organizationId: "org_1" })).toBe(
        "org:org_1",
      );
      expect(
        sokoBotPayerKey({ userId: "user_1", organizationId: "org_1" }),
      ).toBe("user_1:org_1");
      expect(sokoBotPayerKey({ userId: "user_1", organizationId: null })).toBe(
        "user_1:",
      );
    });

    it("reads the organization pool once for its shared bots and keeps personal bots on their owner", async () => {
      poolBalanceMock.mockResolvedValue(0n);
      balanceMock.mockResolvedValue(convertCreditsToCents(10));

      const outOfCredits = await sokoBotIdsOutOfCredits([
        { id: "shared_1", userId: null, organizationId: "org_1" },
        { id: "shared_2", userId: null, organizationId: "org_1" },
        { id: "personal_1", userId: "user_1", organizationId: "org_1" },
      ]);

      expect([...outOfCredits].sort()).toEqual(["shared_1", "shared_2"]);
      expect(poolBalanceMock).toHaveBeenCalledTimes(1);
      expect(poolBalanceMock).toHaveBeenCalledWith(
        "mainnet",
        "org_1",
        expect.anything(),
        {
          projectId: null,
        },
      );
      expect(balanceMock).toHaveBeenCalledTimes(1);
      expect(balanceMock).toHaveBeenCalledWith(
        "mainnet",
        "user_1",
        "org_1",
        expect.anything(),
        { projectId: null },
      );

      poolBalanceMock.mockResolvedValue(convertCreditsToCents(1));
      expect(
        await sokoBotIdsOutOfCredits([
          { id: "shared_1", userId: null, organizationId: "org_1" },
        ]),
      ).toEqual(new Set());
    });

    it("counts a shared bot outside an organization as unfunded", async () => {
      expect(
        await sokoBotIdsOutOfCredits([
          { id: "shared_1", userId: null, organizationId: null },
        ]),
      ).toEqual(new Set(["shared_1"]));
      expect(poolBalanceMock).not.toHaveBeenCalled();
      expect(balanceMock).not.toHaveBeenCalled();
    });

    it("sends the pause notice only when the organization pool is empty", async () => {
      const now = new Date("2026-10-01T09:00:00.000Z");
      poolBalanceMock.mockResolvedValue(convertCreditsToCents(1));
      await notifySokoBotOutOfCredits(SOKO_BOT_ID, now);
      expect(postNoticeMock).not.toHaveBeenCalled();

      poolBalanceMock.mockResolvedValue(0n);
      await notifySokoBotOutOfCredits(SOKO_BOT_ID, now);
      expect(postNoticeMock).toHaveBeenLastCalledWith({
        sokoBotId: SOKO_BOT_ID,
        content: "I'm paused: utxo AG is out of credits.",
        key: `out-of-credits:${SOKO_BOT_ID}:2026-10-01`,
      });
      expect(balanceMock).not.toHaveBeenCalled();
    });

    it("gates a turn on the member's seat even when the pool has credits", async () => {
      poolBalanceMock.mockResolvedValue(convertCreditsToCents(500));
      // getBalance reads through the member's seat; no seat sees nothing.
      balanceMock.mockResolvedValue(0n);

      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).rejects.toThrow("Insufficient organization credits to start");
      expect(balanceMock).toHaveBeenCalledWith(
        "mainnet",
        "user_2",
        "org_1",
        expect.anything(),
        { projectId: null },
      );
      expect(poolBalanceMock).not.toHaveBeenCalled();

      balanceMock.mockResolvedValue(convertCreditsToCents(1));
      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).resolves.toBeUndefined();
    });

    it("reads the cost history across every member of the bot", async () => {
      balanceMock.mockResolvedValue(convertCreditsToCents(50));
      turnFindManyMock.mockResolvedValue([{ id: "turn_other_member" }]);
      usageFindManyMock.mockResolvedValue([
        { cents: convertCreditsToCents(75) },
      ]);

      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).rejects.toThrow("Insufficient organization credits to start");
      for (const mock of [
        turnFindManyMock,
        turnFindFirstMock,
        usageFindManyMock,
      ]) {
        expect(mock.mock.calls[0]?.[0].where).toEqual(
          expect.objectContaining({ sokoBotId: SOKO_BOT_ID }),
        );
        // Turns carry the Requester and usage the payer: neither filter
        // applies, because the organization pays every member's turns.
        expect(mock.mock.calls[0]?.[0].where).not.toHaveProperty("userId");
        expect(mock.mock.calls[0]?.[0].where).not.toHaveProperty(
          "requestedByUserId",
        );
      }
    });

    it("charges the organization through the member the turn ran as", async () => {
      const expected = convertCreditsToCents(100);
      usageFindUniqueMock.mockResolvedValue(null);
      balanceMock.mockResolvedValue(expected);
      prepareConsumptionMock.mockResolvedValue([
        { bucketId: "bucket_org", amount: expected },
      ]);
      recordSpendMock.mockResolvedValue("transaction_1");
      const input = {
        turnId: "turn_1",
        sokoBotId: SOKO_BOT_ID,
        userId: "user_2",
        costUsdMicros: 1_000_000n,
      };

      const tx = transactionClient();
      await recordSokoBotTurnUsage(
        input,
        tx as never,
        createNetworkScope("mainnet"),
      );
      expect(prepareConsumptionMock).toHaveBeenCalledWith(
        "mainnet",
        "user_2",
        "org_1",
        expected,
        expect.anything(),
        { projectId: null },
      );
      expect(recordSpendMock).toHaveBeenCalledWith(
        "mainnet",
        expect.objectContaining({
          userId: "user_2",
          organizationId: "org_1",
        }),
        expect.anything(),
      );
      expectDebitOn(tx);

      vi.clearAllMocks();
      usageFindUniqueMock.mockResolvedValue(null);
      balanceMock.mockResolvedValue(0n);
      await expect(
        recordSokoBotTurnUsage(
          input,
          transactionClient() as never,
          createNetworkScope("mainnet"),
        ),
      ).resolves.toEqual({
        chargedCents: 0n,
        expectedCents: expected,
        shortfall: true,
        organizationId: "org_1",
        cusoProjectId: null,
      });
      expect(recordSpendMock).not.toHaveBeenCalled();
      expect(poolBalanceMock).not.toHaveBeenCalled();
    });
  });

  describe("for Cuso, a shared bot with a Project", () => {
    const PROJECT_ID = "01960001-0001-7001-8001-0000000000aa";
    const scope = { projectId: PROJECT_ID };

    beforeEach(() => {
      botFindUniqueMock.mockResolvedValue({
        userId: null,
        projectId: PROJECT_ID,
        workspace: {
          organizationId: "org_1",
          organization: { name: "utxo AG" },
        },
      });
      usageFindUniqueMock.mockResolvedValue(null);
      recordSpendMock.mockResolvedValue("transaction_1");
    });

    it("charges a turn and caps it at the balance of his Project", async () => {
      const balance = convertCreditsToCents(40);
      balanceMock.mockResolvedValue(balance);
      prepareConsumptionMock.mockResolvedValue([
        { bucketId: "bucket_project", amount: balance },
      ]);
      const tx = transactionClient();

      const result = await recordSokoBotTurnUsage(
        {
          turnId: "turn_1",
          sokoBotId: SOKO_BOT_ID,
          userId: null,
          costUsdMicros: 1_000_000n,
        },
        tx as never,
        createNetworkScope("mainnet"),
      );

      expect(result).toMatchObject({ chargedCents: balance, shortfall: true });
      expectDebitOn(tx);
      expect(balanceMock).toHaveBeenCalledWith(
        "mainnet",
        null,
        "org_1",
        expect.anything(),
        scope,
      );
      expect(prepareConsumptionMock).toHaveBeenCalledWith(
        "mainnet",
        null,
        "org_1",
        balance,
        expect.anything(),
        scope,
      );
    });

    it("charges his month review with his Project", async () => {
      balanceMock.mockResolvedValue(convertCreditsToCents(100));
      prepareConsumptionMock.mockResolvedValue([]);

      await recordSokoBotCheckUsage({
        sokoBotId: SOKO_BOT_ID,
        key: "cmo-month-review:1",
        costUsd: 0.01,
      });

      expect(balanceMock).toHaveBeenCalledWith(
        "mainnet",
        null,
        "org_1",
        expect.anything(),
        scope,
      );
      expect(prepareConsumptionMock).toHaveBeenCalledWith(
        "mainnet",
        null,
        "org_1",
        convertCreditsToCents(1),
        expect.anything(),
        scope,
      );
      expectDebitOn(opened.tx);
    });

    it("gates his turn on the balance of his Project", async () => {
      balanceMock.mockResolvedValue(convertCreditsToCents(1));

      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).resolves.toBeUndefined();
      expect(balanceMock).toHaveBeenCalledWith(
        "mainnet",
        "user_2",
        "org_1",
        expect.anything(),
        scope,
      );
    });

    it("reads his Project with the pool for the out-of-credits check and notice", async () => {
      poolBalanceMock.mockResolvedValue(convertCreditsToCents(1));

      const outOfCredits = await sokoBotIdsOutOfCredits([
        {
          id: "cuso",
          userId: null,
          organizationId: "org_1",
          projectId: PROJECT_ID,
        },
        { id: "shared", userId: null, organizationId: "org_1" },
      ]);

      expect(outOfCredits).toEqual(new Set());
      // Another Project's or the plain pool's balance is a different payer.
      expect(poolBalanceMock).toHaveBeenCalledTimes(2);
      expect(poolBalanceMock).toHaveBeenCalledWith(
        "mainnet",
        "org_1",
        expect.anything(),
        scope,
      );
      expect(poolBalanceMock).toHaveBeenCalledWith(
        "mainnet",
        "org_1",
        expect.anything(),
        {
          projectId: null,
        },
      );

      vi.clearAllMocks();
      poolBalanceMock.mockResolvedValue(0n);
      await notifySokoBotOutOfCredits(SOKO_BOT_ID);
      expect(poolBalanceMock).toHaveBeenCalledWith(
        "mainnet",
        "org_1",
        expect.anything(),
        scope,
      );
      expect(postNoticeMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("for Cuso in free hiring (ADR 0068)", () => {
    const PROJECT_ID = "01960001-0001-7001-8001-0000000000aa";

    beforeEach(() => {
      botFindUniqueMock.mockResolvedValue({
        userId: null,
        projectId: PROJECT_ID,
        versionId: CMO_SOKO_BOT_VERSION_IDS[0],
        workspace: { organizationId: "org_1" },
      });
      freeHiringMock.mockResolvedValue(true);
      usageFindUniqueMock.mockResolvedValue(null);
      balanceMock.mockResolvedValue(0n);
    });

    it("starts his turn with no credits, gated only on the member's Seat", async () => {
      hasSeatMock.mockResolvedValue(true);
      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).resolves.toBeUndefined();
      await expect(
        requireSokoBotTurnFunding(null, SOKO_BOT_ID),
      ).resolves.toBeUndefined();

      hasSeatMock.mockResolvedValue(false);
      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).rejects.toMatchObject({ reason: "seat" });
    });

    it("charges nothing for his turn and records no shortfall", async () => {
      const result = await recordSokoBotTurnUsage(
        {
          turnId: "turn_1",
          sokoBotId: SOKO_BOT_ID,
          userId: null,
          costUsdMicros: 1_000_000n,
        },
        transactionClient() as never,
        createNetworkScope("mainnet"),
      );

      // No wallet drawn on: the low-balance check after a charge stays quiet.
      expect(result).toEqual({
        chargedCents: 0n,
        expectedCents: expect.any(BigInt),
        shortfall: false,
        organizationId: null,
        cusoProjectId: PROJECT_ID,
      });
      expect(recordSpendMock).not.toHaveBeenCalled();
      expect(usageCreateMock).not.toHaveBeenCalled();
    });

    it("pauses his turns without a paid CMO plan, pool credits or not", async () => {
      freeHiringMock.mockResolvedValue(false);
      subscribedMock.mockResolvedValue(false);
      balanceMock.mockResolvedValue(convertCreditsToCents(1_000));

      await expect(
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
      ).rejects.toMatchObject({ reason: "cmo_paused" });
      expect(subscribedMock).toHaveBeenCalledWith(
        expect.objectContaining({ network: "mainnet" }),
        PROJECT_ID,
        expect.any(Date),
      );
    });

    describe("a recovery email turn (docs/features/cmo-recovery-emails.md)", () => {
      beforeEach(() => {
        freeHiringMock.mockResolvedValue(false);
        subscribedMock.mockResolvedValue(false);
        balanceMock.mockResolvedValue(0n);
        hasSeatMock.mockResolvedValue(true);
      });

      it("runs at checkout past the pause, while any other turn of his stays refused", async () => {
        atCheckoutMock.mockResolvedValue(true);
        await expect(
          requireSokoBotTurnFunding("user_2", SOKO_BOT_ID, {
            cmoRecoveryEmail: true,
          }),
        ).resolves.toEqual({});
        expect(atCheckoutMock).toHaveBeenCalledWith(
          expect.objectContaining({ network: "mainnet" }),
          PROJECT_ID,
        );
        await expect(
          requireSokoBotTurnFunding("user_2", SOKO_BOT_ID),
        ).rejects.toMatchObject({ reason: "cmo_paused" });
      });

      it("stays refused when the pause is not checkout (a failed payment)", async () => {
        atCheckoutMock.mockResolvedValue(false);
        await expect(
          requireSokoBotTurnFunding("user_2", SOKO_BOT_ID, {
            cmoRecoveryEmail: true,
          }),
        ).rejects.toMatchObject({ reason: "cmo_paused" });
      });

      it("still needs the member's Seat", async () => {
        atCheckoutMock.mockResolvedValue(true);
        hasSeatMock.mockResolvedValue(false);
        await expect(
          requireSokoBotTurnFunding("user_2", SOKO_BOT_ID, {
            cmoRecoveryEmail: true,
          }),
        ).rejects.toMatchObject({ reason: "seat" });
      });

      it("charges nothing at checkout when Core wrote its brief, and charges a turn without one", async () => {
        atCheckoutMock.mockResolvedValue(true);
        runtimeEventMock.mockResolvedValue({ id: "event_1" });
        const charge = () =>
          recordSokoBotTurnUsage(
            {
              turnId: "turn_1",
              sokoBotId: SOKO_BOT_ID,
              userId: null,
              costUsdMicros: 1_000_000n,
            },
            transactionClient() as never,
            createNetworkScope("mainnet"),
          );

        await expect(charge()).resolves.toMatchObject({
          chargedCents: 0n,
          shortfall: false,
        });
        expect(runtimeEventMock).toHaveBeenCalledWith({
          where: { turnId: "turn_1", type: "cmo.recovery_email.brief" },
          select: { id: true },
        });
        expect(recordSpendMock).not.toHaveBeenCalled();

        runtimeEventMock.mockResolvedValue(null);
        balanceMock.mockResolvedValue(convertCreditsToCents(1_000));
        const paid = await charge();
        expect(paid.chargedCents).toBeGreaterThan(0n);
      });
    });

    describe("Cuso's answer to a reply on recovery email D (decision 9)", () => {
      beforeEach(() => {
        freeHiringMock.mockResolvedValue(false);
        subscribedMock.mockResolvedValue(false);
        balanceMock.mockResolvedValue(0n);
        hasSeatMock.mockResolvedValue(true);
        atCheckoutMock.mockResolvedValue(true);
        turnCountMock.mockResolvedValue(0);
        emailThreadForTurnMock.mockImplementation(
          async (_db: unknown, turn: { chatMentionId: string }) =>
            turn.chatMentionId === "mention_email" ? "thread_1" : null,
        );
      });

      const thread = (askKey: string | null, sokoBotId = SOKO_BOT_ID) =>
        threadFindUniqueMock.mockResolvedValue({ askKey, sokoBotId });
      const reply = (chatMentionId: string) =>
        requireSokoBotTurnFunding("user_2", SOKO_BOT_ID, { chatMentionId });

      it("runs at checkout on email D's thread", async () => {
        thread("recovery:d:2:strategy-1");
        // It names the thread, so the bot lock recounts it.
        await expect(reply("mention_email")).resolves.toEqual({
          checkoutReplyThreadId: "thread_1",
        });
        expect(atCheckoutMock).toHaveBeenCalledWith(
          expect.objectContaining({ network: "mainnet" }),
          PROJECT_ID,
        );
      });

      it.each([
        [
          "a chat message",
          "mention_chat",
          "recovery:d:1:strategy-1",
          SOKO_BOT_ID,
        ],
        [
          "email C's thread",
          "mention_email",
          "recovery:c:1:strategy-1",
          SOKO_BOT_ID,
        ],
        [
          "an ask's thread",
          "mention_email",
          "strategy:strategy-1",
          SOKO_BOT_ID,
        ],
        [
          "another Cuso's thread",
          "mention_email",
          "recovery:d:1:strategy-1",
          "other-bot",
        ],
      ])("stays paused on %s", async (_, mention, askKey, sokoBotId) => {
        thread(askKey, sokoBotId);
        await expect(reply(mention)).rejects.toMatchObject({
          reason: "cmo_paused",
        });
      });

      it("answers the thread's 3rd reply free and pauses the 4th", async () => {
        thread("recovery:d:1:strategy-1");
        turnCountMock.mockResolvedValue(2);
        await expect(reply("mention_email")).resolves.toEqual({
          checkoutReplyThreadId: "thread_1",
        });
        // A failed or cancelled answer answered nothing: it does not count.
        expect(turnCountMock).toHaveBeenCalledWith({
          where: {
            sokoBotId: SOKO_BOT_ID,
            source: "CHAT",
            status: { notIn: ["FAILED", "CANCELLED"] },
            chatMention: {
              message: {
                metadata: { path: ["email_thread_id"], equals: "thread_1" },
              },
            },
          },
        });
        turnCountMock.mockResolvedValue(3);
        await expect(reply("mention_email")).rejects.toMatchObject({
          reason: "cmo_paused",
        });
      });

      it("recounts under the bot lock: a reply that lost the race to the last free answer stays paused", async () => {
        const tx = { sokoBotTurn: { count: turnCountMock } } as never;
        turnCountMock.mockResolvedValue(2);
        await expect(
          requireCmoCheckoutReplyLeft(tx, SOKO_BOT_ID, "thread_1", "turn_9"),
        ).resolves.toBeUndefined();
        expect(turnCountMock).toHaveBeenCalledWith({
          where: expect.objectContaining({ id: { not: "turn_9" } }),
        });
        turnCountMock.mockResolvedValue(3);
        await expect(
          requireCmoCheckoutReplyLeft(tx, SOKO_BOT_ID, "thread_1"),
        ).rejects.toMatchObject({ reason: "cmo_paused" });
      });

      it("stays paused on email D's thread once he is past checkout", async () => {
        thread("recovery:d:1:strategy-1");
        atCheckoutMock.mockResolvedValue(false);
        await expect(reply("mention_email")).rejects.toMatchObject({
          reason: "cmo_paused",
        });
      });

      it("charges nothing for the answer at checkout, and charges a chat turn", async () => {
        thread("recovery:d:1:strategy-1");
        runtimeEventMock.mockResolvedValue(null);
        const charge = () =>
          recordSokoBotTurnUsage(
            {
              turnId: "turn_1",
              sokoBotId: SOKO_BOT_ID,
              userId: null,
              costUsdMicros: 1_000_000n,
            },
            transactionClient() as never,
            createNetworkScope("mainnet"),
          );

        const startedAt = new Date("2027-01-14T12:00:00Z");
        turnFindUniqueMock.mockResolvedValue({
          source: "CHAT",
          chatMentionId: "mention_email",
          createdAt: startedAt,
        });
        // The thread's 3rd reply: two answered before it.
        turnCountMock.mockResolvedValue(2);
        await expect(charge()).resolves.toMatchObject({ chargedCents: 0n });
        expect(recordSpendMock).not.toHaveBeenCalled();
        expect(turnCountMock).toHaveBeenCalledWith({
          where: expect.objectContaining({ createdAt: { lt: startedAt } }),
        });

        // The 4th is charged like any turn.
        turnCountMock.mockResolvedValue(3);
        balanceMock.mockResolvedValue(convertCreditsToCents(1_000));
        expect((await charge()).chargedCents).toBeGreaterThan(0n);
        recordSpendMock.mockClear();

        turnFindUniqueMock.mockResolvedValue({
          source: "CHAT",
          chatMentionId: "mention_chat",
          createdAt: startedAt,
        });
        expect((await charge()).chargedCents).toBeGreaterThan(0n);
      });
    });

    it("names his Project on a charge, so the pool's low-credit notice skips it", async () => {
      freeHiringMock.mockResolvedValue(false);
      balanceMock.mockResolvedValue(convertCreditsToCents(1_000));

      const result = await recordSokoBotTurnUsage(
        {
          turnId: "turn_1",
          sokoBotId: SOKO_BOT_ID,
          userId: null,
          costUsdMicros: 1_000_000n,
        },
        transactionClient() as never,
        createNetworkScope("mainnet"),
      );

      expect(result).toMatchObject({
        organizationId: "org_1",
        cusoProjectId: PROJECT_ID,
      });
      expect(result.chargedCents).toBeGreaterThan(0n);
    });

    it("names no Cuso Project for another bot of a Project, whose pool notice stays", async () => {
      botFindUniqueMock.mockResolvedValue({
        userId: null,
        projectId: PROJECT_ID,
        versionId: "v16",
        workspace: { organizationId: "org_1" },
      });
      balanceMock.mockResolvedValue(convertCreditsToCents(1_000));

      const result = await recordSokoBotTurnUsage(
        {
          turnId: "turn_1",
          sokoBotId: SOKO_BOT_ID,
          userId: null,
          costUsdMicros: 1_000_000n,
        },
        transactionClient() as never,
        createNetworkScope("mainnet"),
      );

      expect(result).toMatchObject({
        organizationId: "org_1",
        cusoProjectId: null,
      });
    });

    it("charges and gates him as before once free hiring ended", async () => {
      freeHiringMock.mockResolvedValue(false);
      subscribedMock.mockResolvedValue(true);

      await expect(
        requireSokoBotTurnFunding(null, SOKO_BOT_ID),
      ).rejects.toMatchObject({ reason: "credits" });
      expect(
        await recordSokoBotTurnUsage(
          {
            turnId: "turn_1",
            sokoBotId: SOKO_BOT_ID,
            userId: null,
            costUsdMicros: 1_000_000n,
          },
          transactionClient() as never,
          createNetworkScope("mainnet"),
        ),
      ).toMatchObject({ chargedCents: 0n, shortfall: true });
    });

    it("never asks about free hiring for a bot that is not on CMO's version", async () => {
      botFindUniqueMock.mockResolvedValue({
        userId: null,
        projectId: PROJECT_ID,
        versionId: null,
        workspace: { organizationId: "org_1" },
      });

      await expect(
        requireSokoBotTurnFunding(null, SOKO_BOT_ID),
      ).rejects.toMatchObject({ reason: "credits" });
      expect(freeHiringMock).not.toHaveBeenCalled();
    });
  });

  it("keeps a personal bot's cost history and notice on its owner", async () => {
    botFindUniqueMock.mockResolvedValue({
      userId: "user_1",
      workspace: { organizationId: null, organization: null },
    });
    balanceMock.mockResolvedValue(0n);
    turnFindManyMock.mockResolvedValue([{ id: "turn_done" }]);

    await expect(
      requireSokoBotTurnFunding("user_1", SOKO_BOT_ID),
    ).rejects.toBeInstanceOf(SokoBotBillingAccessError);
    // Usage rows have no Requester column: they record who paid.
    expect(usageFindManyMock.mock.calls[0]?.[0].where).toEqual(
      expect.objectContaining({ sokoBotId: SOKO_BOT_ID, userId: "user_1" }),
    );
    expect(usageFindManyMock.mock.calls[0]?.[0].where).not.toHaveProperty(
      "requestedByUserId",
    );
    expect(turnFindManyMock.mock.calls[0]?.[0].where).toEqual(
      expect.objectContaining({
        sokoBotId: SOKO_BOT_ID,
        requestedByUserId: "user_1",
      }),
    );
    expect(turnFindFirstMock.mock.calls[0]?.[0].where).toEqual(
      expect.objectContaining({ requestedByUserId: "user_1" }),
    );

    await notifySokoBotOutOfCredits(SOKO_BOT_ID);
    expect(postNoticeMock).toHaveBeenCalledTimes(1);
    expect(poolBalanceMock).not.toHaveBeenCalled();
  });
});
