/**
 * Shared world of the x402 Job hire suites on PostgreSQL
 * (`services/x402-job*.postgres.test.ts`): fixed constants, the module
 * loader, a resource stub, a node stub that signs a real EIP-3009
 * authorization, and a world that seeds payers, Tasks and a listed x402
 * Agent and removes them again. Each suite keeps its own `vi.mock` calls.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { VendorTrustTier } from "@sokosumi/database";
import { convertCreditsToCents } from "@sokosumi/utils";
import { ok } from "neverthrow";
import { privateKeyToAccount } from "viem/accounts";
import { type Mock, vi } from "vitest";
import { readinessKey } from "@/lib/agent-catalog/readiness";

export const ORIGIN = "https://example.com";
export const SETUP_TIMEOUT = 60_000;
export const CASE_TIMEOUT = 60_000;
export const DAY = 86_400_000;
export const CREDIT = convertCreditsToCents(1);
export const CAIP2 = "eip155:8453";
export const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
export const ASSET_NAME = "USD Coin";
export const PAY_TO = "0x1111111111111111111111111111111111111111";
export const OTHER_PAY_TO = "0x2222222222222222222222222222222222222222";
export const PAYER = privateKeyToAccount(`0x${"01".repeat(32)}`);
/** 2 USDC at 1 credit per USDC: 2 credits. */
export const ASKED = 2_000_000n;
export const RESOURCE = "https://agent.example.com/api/research";
export const ANSWER = JSON.stringify({ summary: "x402 answer" });
export const READINESS_KEY = readinessKey("mainnet", "x402");

export async function load() {
  delete (globalThis as { coreDatabase?: unknown }).coreDatabase;
  vi.resetModules();
  vi.unstubAllEnvs();
  vi.stubEnv("NETWORK", "Mainnet");
  const fixture = await import("@/test-fixtures/core-session");
  const { default: prisma } = await import("@/lib/db/prisma");
  const { createNetworkScope } = await import("@/lib/db/network-scope");
  const { createPersonalWorkspace } = await import(
    "@/helpers/personal-workspace"
  );
  const { workspaceRepository } = await import(
    "@sokosumi/database/repositories"
  );
  return {
    fixture,
    prisma,
    mainnet: () => createNetworkScope("mainnet").networkDb,
    createPersonalWorkspace,
    workspaceRepository,
    app: fixture.createCoreApp(),
  };
}
export type Loaded = Awaited<ReturnType<typeof load>>;

export function accepted(payTo = PAY_TO, amount = ASKED) {
  return {
    scheme: "exact",
    network: CAIP2,
    asset: USDC,
    amount: String(amount),
    payTo,
    maxTimeoutSeconds: 60,
    extra: { name: ASSET_NAME, version: "2" },
  };
}

/** The node's answer: a real EIP-3009 authorization of the forwarded entry. */
export async function signed(request: unknown) {
  const entry = (
    request as { paymentRequired: { accepts: ReturnType<typeof accepted>[] } }
  ).paymentRequired.accepts[0];
  if (!entry) throw new Error("No entry forwarded");
  const nonce = `0x${randomBytes(32).toString("hex")}` as const;
  const validBefore = Math.floor(Date.now() / 1000) + 60;
  const signature = await PAYER.signTypedData({
    domain: {
      name: ASSET_NAME,
      version: "2",
      chainId: 8453,
      verifyingContract: USDC,
    },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: {
      from: PAYER.address,
      to: entry.payTo as `0x${string}`,
      value: BigInt(entry.amount),
      validAfter: 0n,
      validBefore: BigInt(validBefore),
      nonce,
    },
  });
  const authorization = {
    from: PAYER.address.toLowerCase(),
    to: entry.payTo,
    value: entry.amount,
    validAfter: "0",
    validBefore: String(validBefore),
    nonce,
  };
  return ok({
    attemptId: `fixture-attempt-${randomUUID()}`,
    payer: PAYER.address.toLowerCase(),
    caip2Network: CAIP2,
    asset: USDC,
    amount: entry.amount,
    payTo: entry.payTo,
    xPaymentHeader: Buffer.from(
      JSON.stringify({
        x402Version: 2,
        accepted: entry,
        payload: { signature, authorization },
      }),
    ).toString("base64"),
    paymentPayload: { payload: { authorization } },
    paymentPayloadHash: `0x${randomBytes(32).toString("hex")}`,
    paymentIdentifier: null,
  });
}

/**
 * The resource: 402 with `demand` unpaid; with a payment header, `paid`.
 * Records the payment headers it saw.
 */
export function serveResource(
  resource: Mock,
  demand: () => unknown,
  paid: (header: string) => Response = () =>
    new Response(ANSWER, { status: 200 }),
) {
  const paidHeaders: string[] = [];
  resource.mockReset();
  resource.mockImplementation(
    async (_url: string, init: { headers?: Record<string, string> }) => {
      const header = init.headers?.["PAYMENT-SIGNATURE"];
      if (header) {
        paidHeaders.push(header);
        return paid(header);
      }
      return new Response(JSON.stringify(demand()), { status: 402 });
    },
  );
  return paidHeaders;
}

export const demandOf = (entry = accepted()) => ({
  x402Version: 2,
  resource: { url: RESOURCE },
  accepts: [entry],
});

export function createWorld(loaded: Loaded) {
  const { prisma, mainnet } = loaded;
  const runId = randomUUID();
  const made = {
    userIds: [] as string[],
    organizationIds: [] as string[],
    workspaceIds: [] as string[],
    taskIds: [] as string[],
    vendorIds: [] as string[],
    agentIds: [] as string[],
    pricingIds: [] as string[],
  };
  const removals: (() => Promise<unknown>)[] = [];
  const billedTo = () => ({
    OR: [
      { userId: { in: made.userIds } },
      { organizationId: { in: made.organizationIds } },
    ],
  });

  async function grant(
    owner: { userId: string } | { organizationId: string },
    credits: bigint,
  ) {
    await mainnet().transaction.create({
      data: {
        amount: credits * CREDIT,
        ...owner,
        sourceCreditBucket: {
          create: {
            amount: credits * CREDIT,
            ...owner,
            expiresAt: new Date(Date.now() + 20 * DAY),
          },
        },
      },
    });
  }

  return {
    made,
    grant,
    /** A user in a personal workspace with 4 credits and an API key. */
    async person(name: string) {
      const user = await loaded.fixture.createPasswordUser(`${name} ${runId}`);
      made.userIds.push(user.id);
      const workspace = await loaded.createPersonalWorkspace(user.id);
      made.workspaceIds.push(workspace.id);
      await mainnet().creditBucket.deleteMany({ where: { userId: user.id } });
      await mainnet().transaction.deleteMany({ where: { userId: user.id } });
      await grant({ userId: user.id }, 4n);
      return {
        userId: user.id,
        workspaceId: workspace.id,
        key: await loaded.fixture.createApiKey(user.id),
      };
    },
    /** An Organization with a seated member, 4 pool credits and its slug. */
    async organization(name: string) {
      const member = await loaded.fixture.createPasswordUser(
        `${name} ${runId}`,
      );
      made.userIds.push(member.id);
      const slug = `x402-job-${randomUUID()}`;
      await prisma.organization.create({
        data: {
          id: slug,
          name: `x402 job fixture ${runId}`,
          slug,
          members: {
            create: {
              userId: member.id,
              role: "member",
              seatAssignedAt: new Date(),
            },
          },
        },
      });
      made.organizationIds.push(slug);
      const workspace =
        await loaded.workspaceRepository.upsertOrganizationWorkspace({
          organizationId: slug,
          tx: prisma,
        });
      made.workspaceIds.push(workspace.id);
      await grant({ organizationId: slug }, 4n);
      return {
        organizationId: slug,
        slug,
        key: await loaded.fixture.createApiKey(member.id),
      };
    },
    /** Another seated member of the Organization, and their API key. */
    async member(organizationId: string, name: string) {
      const user = await loaded.fixture.createPasswordUser(`${name} ${runId}`);
      made.userIds.push(user.id);
      await prisma.member.create({
        data: {
          organizationId,
          userId: user.id,
          role: "member",
          seatAssignedAt: new Date(),
        },
      });
      return {
        userId: user.id,
        key: await loaded.fixture.createApiKey(user.id),
      };
    },
    /** A Task of the person, assigned to a new Coworker, and its key. */
    async task(
      person: { userId: string; workspaceId: string },
      options?: { trustTier?: VendorTrustTier },
    ) {
      const { token, vendorId } = await loaded.fixture.createCoworkerKey(
        options?.trustTier ? { trustTier: options.trustTier } : undefined,
      );
      made.vendorIds.push(vendorId);
      const coworker = await prisma.coworker.findFirstOrThrow({
        where: { vendorId },
      });
      await prisma.coworker.update({
        where: { id: coworker.id },
        data: { capabilities: ["tasks"], isWhitelisted: true },
      });
      const task = await prisma.task.create({
        data: {
          ownerId: person.userId,
          creatorUserId: person.userId,
          workspaceId: person.workspaceId,
          assigneeId: coworker.id,
          name: `x402 job fixture ${runId}`,
          status: "RUNNING",
        },
      });
      made.taskIds.push(task.id);
      return { taskId: task.id, coworkerId: coworker.id, token };
    },
    /**
     * A listed x402 Agent, buy-side ready on Base USDC. Its one source is for
     * `resource`, or for every resource on its origin when null.
     */
    async agent(
      pricingType: "FIXED" | "DYNAMIC" = "FIXED",
      resource: string | null = RESOURCE,
      x402ResourcesUrl = "https://agent.example.com/.well-known/x402",
    ) {
      const kept = await prisma.syncMetadata.findUnique({
        where: { key: READINESS_KEY },
      });
      const cursorId = JSON.stringify([
        {
          caip2Network: CAIP2,
          asset: USDC,
          decimals: 6,
          evmWalletId: "fixture-wallet",
          evmWalletAddress: PAYER.address.toLowerCase(),
        },
      ]);
      const readiness = await prisma.syncMetadata.upsert({
        where: { key: READINESS_KEY },
        create: { key: READINESS_KEY, cursorId, lastSyncedAt: new Date() },
        update: { cursorId, lastSyncedAt: new Date() },
      });
      removals.push(() =>
        kept
          ? prisma.syncMetadata.update({ where: { id: kept.id }, data: kept })
          : prisma.syncMetadata.deleteMany({ where: { id: readiness.id } }),
      );
      const unit = `${CAIP2}/erc20:${USDC}`;
      if (!(await mainnet().creditCost.findFirst({ where: { unit } }))) {
        const cost = await mainnet().creditCost.create({
          data: { unit, centsPerUnit: 10n ** 10n },
        });
        removals.push(() =>
          mainnet().creditCost.deleteMany({ where: { id: cost.id } }),
        );
      }
      const id = randomUUID();
      const pricingId = randomUUID();
      made.agentIds.push(id);
      made.pricingIds.push(pricingId);
      await mainnet().agent.create({
        data: {
          id,
          blockchainIdentifier: randomUUID(),
          type: "X402",
          name: `x402 job fixture ${runId}`,
          description: "Fixture",
          isShown: true,
          lastUptimeCheck: new Date(),
          uptimeCount: 1,
          uptimeCheckCount: 1,
          x402ResourcesUrl,
          pricing: { create: { id: pricingId, pricingType: "UNKNOWN" } },
          paymentSources: {
            create: {
              sourceIndex: 0,
              chain: "EVM",
              network: CAIP2,
              scheme: "exact",
              payTo: PAY_TO,
              address: USDC,
              resource,
              pricingType,
              ...(pricingType === "FIXED" && {
                amounts: {
                  create: { unit: USDC, amount: ASKED, decimals: 6 },
                },
              }),
            },
          },
        },
      });
      return id;
    },
    /** Debits of the fixture's payers (negative Transactions), oldest first. */
    async debits() {
      return mainnet().transaction.findMany({
        where: { ...billedTo(), amount: { lt: 0n } },
        orderBy: { createdAt: "asc" },
        select: { amount: true, userId: true, organizationId: true },
      });
    },
    async jobs() {
      return mainnet().job.findMany({
        where: { agentId: { in: made.agentIds } },
        include: { events: { orderBy: { createdAt: "asc" } } },
      });
    },
    async remove() {
      const db = mainnet();
      await db.job.deleteMany({ where: { agentId: { in: made.agentIds } } });
      await prisma.taskSpendApproval.deleteMany({
        where: { taskId: { in: made.taskIds } },
      });
      await prisma.coworkerGrant.deleteMany({
        where: { workspaceId: { in: made.workspaceIds } },
      });
      await prisma.task.deleteMany({ where: { id: { in: made.taskIds } } });
      await db.creditConsumption.deleteMany({
        where: { transaction: billedTo() },
      });
      await db.creditBucket.deleteMany({ where: billedTo() });
      await db.transaction.deleteMany({ where: billedTo() });
      await db.agent.deleteMany({ where: { id: { in: made.agentIds } } });
      await db.agentPricing.deleteMany({
        where: { id: { in: made.pricingIds } },
      });
      for (const removal of removals.reverse()) await removal();
      await prisma.coworker.deleteMany({
        where: { vendorId: { in: made.vendorIds } },
      });
      await prisma.vendor.deleteMany({ where: { id: { in: made.vendorIds } } });
      await prisma.workspace.deleteMany({
        where: { id: { in: made.workspaceIds } },
      });
      await prisma.organization.deleteMany({
        where: { id: { in: made.organizationIds } },
      });
      await prisma.subscription.deleteMany({
        where: { referenceId: { in: made.userIds } },
      });
      await prisma.user.deleteMany({ where: { id: { in: made.userIds } } });
    },
  };
}
export type World = ReturnType<typeof createWorld>;

/** The 2xx body of both hire routes. */
export interface X402JobHireBody {
  job: {
    id: string;
    status: string;
    name?: string | null;
    projectId?: string | null;
    result?: string | null;
  };
  quotedCredits: number;
  chargedCredits: number;
  httpStatus: number | null;
  contentType: string | null;
  result: string | null;
}

/** Per-case world, a request helper and a hire body, for one suite. */
export function createHarness(
  loadedOf: () => Loaded,
  outside: { payX402: Mock; resource: Mock },
  background: Promise<unknown>[],
) {
  async function withWorld(run: (world: World) => Promise<void>) {
    const world = createWorld(loadedOf());
    outside.payX402.mockReset();
    outside.payX402.mockImplementation(signed);
    try {
      await run(world);
    } finally {
      while (background.length > 0) {
        await Promise.allSettled(background.splice(0));
      }
      await world.remove();
    }
  }

  async function post(
    path: string,
    key: string,
    body: Record<string, unknown>,
    headers: Record<string, string> = {},
  ) {
    const response = await loadedOf().app.request(`${ORIGIN}/v1${path}`, {
      method: "POST",
      headers: {
        origin: ORIGIN,
        "content-type": "application/json",
        authorization: `Bearer ${key}`,
        ...headers,
      },
      body: JSON.stringify(body),
    });
    const parsed = (await response.json()) as {
      data?: X402JobHireBody;
      kind?: string;
      message?: string;
      quotedCredits?: number;
    };
    return { status: response.status, ...parsed };
  }

  const hire = (extra: Record<string, unknown> = {}) => ({
    resource: RESOURCE,
    method: "POST",
    body: { prompt: "research" },
    idempotencyKey: `key-${randomUUID()}`,
    ...extra,
  });

  return { withWorld, post, hire };
}
