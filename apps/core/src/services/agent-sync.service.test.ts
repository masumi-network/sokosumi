import {
  AgentEntryType,
  AgentStatus,
  PaymentType,
  PricingType,
} from "@sokosumi/database";
import { err, ok } from "neverthrow";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createNetworkScope } from "@/lib/db/network-scope";
import type { Network } from "@/lib/network";
import { REDACTED_SECRET } from "@/lib/secret-redaction";
import {
  causeMessage,
  coreLogEvents,
  expectCoreLog,
  expectCoreLogWhys,
} from "@/test/core-log";
import { testNetworkScope } from "@/test-fixtures/network-scope";
import { READINESS_BUDGET } from "./agent-sync.readiness.js";

const {
  agentCreateMock,
  captureExceptionMock,
  captureMessageMock,
  creditCostFindManyMock,
  exampleOutputDeleteManyMock,
  agentFindFirstMock,
  ratingFindManyMock,
  ratingUpdateMock,
  ratingDeleteMock,
  overrideFindUniqueMock,
  overrideUpdateMock,
  x402PaymentUpdateManyMock,
  x402ActionUpdateManyMock,
  executeRawMock,
  queryRawMock,
  agentFindManyMock,
  agentFindUniqueMock,
  agentFixedPricingDeleteMock,
  agentPaymentSourceDeleteManyMock,
  agentPricingFindUniqueMock,
  agentPricingUpdateMock,
  agentUpdateManyMock,
  agentUpdateMock,
  getAgentsDiffMock,
  getCardanoV2RailReadinessMock,
  jobUpdateManyMock,
  openrouterGenerateAgentSummaryMock,
  syncMetadataDeleteManyMock,
  syncMetadataCreateManyMock,
  syncMetadataFindUniqueMock,
  syncMetadataUpdateManyMock,
  syncMetadataUpsertMock,
  tagUpsertMock,
  transactionMock,
  unitValueDeleteManyMock,
} = vi.hoisted(() => ({
  agentCreateMock: vi.fn(),
  captureExceptionMock: vi.fn(),
  captureMessageMock: vi.fn(),
  creditCostFindManyMock: vi.fn(),
  exampleOutputDeleteManyMock: vi.fn(),
  agentFindFirstMock: vi.fn(),
  ratingFindManyMock: vi.fn(),
  ratingUpdateMock: vi.fn(),
  ratingDeleteMock: vi.fn(),
  overrideFindUniqueMock: vi.fn(),
  overrideUpdateMock: vi.fn(),
  x402PaymentUpdateManyMock: vi.fn(),
  x402ActionUpdateManyMock: vi.fn(),
  executeRawMock: vi.fn(),
  queryRawMock: vi.fn(),
  agentFindManyMock: vi.fn(),
  agentFindUniqueMock: vi.fn(),
  agentFixedPricingDeleteMock: vi.fn(),
  agentPaymentSourceDeleteManyMock: vi.fn(),
  agentPricingFindUniqueMock: vi.fn(),
  agentPricingUpdateMock: vi.fn(),
  agentUpdateManyMock: vi.fn(),
  agentUpdateMock: vi.fn(),
  getAgentsDiffMock: vi.fn(),
  getCardanoV2RailReadinessMock: vi.fn(),
  jobUpdateManyMock: vi.fn(),
  openrouterGenerateAgentSummaryMock: vi.fn(),
  syncMetadataDeleteManyMock: vi.fn(),
  syncMetadataCreateManyMock: vi.fn(),
  syncMetadataFindUniqueMock: vi.fn(),
  syncMetadataUpdateManyMock: vi.fn(),
  syncMetadataUpsertMock: vi.fn(),
  tagUpsertMock: vi.fn(),
  transactionMock: vi.fn(),
  unitValueDeleteManyMock: vi.fn(),
}));

vi.mock("@sentry/node", () => ({
  captureException: (...args: unknown[]) => captureExceptionMock(...args),
  captureMessage: (...args: unknown[]) => captureMessageMock(...args),
}));

const env = vi.hoisted(() => ({ SHOW_AGENTS_BY_DEFAULT: true }));
vi.mock("@/config/env", () => ({
  getEnv: () => ({
    NETWORK: "Preprod",
    NETWORK_PREPROD_ENABLED: true,
    SHOW_AGENTS_BY_DEFAULT: env.SHOW_AGENTS_BY_DEFAULT,
  }),
}));

vi.mock("@/lib/db/prisma", () => {
  const client = {
    tag: {
      upsert: tagUpsertMock,
    },
    agent: {
      create: agentCreateMock,
      findFirst: agentFindFirstMock,
      findMany: agentFindManyMock,
      findUnique: agentFindUniqueMock,
      update: agentUpdateMock,
      updateMany: agentUpdateManyMock,
    },
    agentPricing: {
      findUnique: agentPricingFindUniqueMock,
      update: agentPricingUpdateMock,
    },
    agentFixedPricing: {
      delete: agentFixedPricingDeleteMock,
    },
    unitValue: {
      deleteMany: unitValueDeleteManyMock,
    },
    agentPaymentSource: {
      deleteMany: agentPaymentSourceDeleteManyMock,
    },
    exampleOutput: {
      deleteMany: exampleOutputDeleteManyMock,
    },
    creditCost: {
      findMany: creditCostFindManyMock,
    },
    syncMetadata: {
      createMany: syncMetadataCreateManyMock,
      deleteMany: syncMetadataDeleteManyMock,
      findUnique: syncMetadataFindUniqueMock,
      updateMany: syncMetadataUpdateManyMock,
      upsert: syncMetadataUpsertMock,
    },
    $transaction: transactionMock,
    $executeRaw: executeRawMock,
    $queryRaw: queryRawMock,
  };
  return { default: client, networkPrisma: () => client };
});

async function getAgentSyncService(network: Network = "mainnet") {
  const module = await import("./agent-sync.service");
  const scope =
    network === "mainnet" ? testNetworkScope() : createNetworkScope(network);
  const { syncRegistryAgents, syncAgentSummaries } = module.agentSyncService;
  const lease = {
    stamp: async () => {},
    write: <T>(work: (db: typeof scope.networkDb) => Promise<T>) =>
      work(scope.networkDb),
    writeShared: <T>(work: (db: typeof scope.sharedDb) => Promise<T>) =>
      work(scope.sharedDb),
    writeCursor: async (
      name: string,
      cursor: Parameters<
        Parameters<typeof syncRegistryAgents>[3]["lease"]["writeCursor"]
      >[1],
    ) => {
      if (cursor === null) resetCursorMock(name);
      else advanceCursorMock(name, cursor);
    },
  };
  return {
    ...module.agentSyncService,
    syncRegistryAgents: (
      name: string,
      options: Omit<Parameters<typeof syncRegistryAgents>[3], "lease">,
    ) =>
      syncRegistryAgents(
        scope,
        { network: scope.network, getAgentsDiff: getAgentsDiffMock },
        name,
        { ...options, lease },
      ),
    syncAgentSummaries: (options: SyncExecutionOptions) =>
      syncAgentSummaries(
        scope,
        { generateAgentSummary: openrouterGenerateAgentSummaryMock },
        { ...options, write: lease.write },
      ),
  };
}

const AGENTS_SYNC_METADATA_KEY = "agents-sync-metadata";
const advanceCursorMock = vi.fn();
const resetCursorMock = vi.fn();

interface SyncExecutionOptions {
  abortSignal: AbortSignal;
  shouldContinue: () => boolean;
}

function createSyncExecutionOptions(
  overrides: Partial<SyncExecutionOptions> = {},
): SyncExecutionOptions {
  return {
    abortSignal: new AbortController().signal,
    shouldContinue: () => true,
    ...overrides,
  };
}

function createTransactionClientMock() {
  return {
    agent: {
      update: agentUpdateMock,
      findUnique: agentFindUniqueMock,
    },
    agentPricing: {
      findUnique: agentPricingFindUniqueMock,
      update: agentPricingUpdateMock,
    },
    agentFixedPricing: {
      delete: agentFixedPricingDeleteMock,
    },
    unitValue: {
      deleteMany: unitValueDeleteManyMock,
    },
    agentPaymentSource: {
      deleteMany: agentPaymentSourceDeleteManyMock,
    },
    exampleOutput: {
      deleteMany: exampleOutputDeleteManyMock,
    },
    job: {
      updateMany: jobUpdateManyMock,
    },
    userAgentRating: {
      findMany: ratingFindManyMock,
      update: ratingUpdateMock,
      delete: ratingDeleteMock,
    },
    agentMetadataOverride: {
      findUnique: overrideFindUniqueMock,
      update: overrideUpdateMock,
    },
    taskX402Payment: {
      updateMany: x402PaymentUpdateManyMock,
    },
    taskX402PaymentAction: {
      updateMany: x402ActionUpdateManyMock,
    },
    $executeRaw: executeRawMock,
  };
}

function createRegistryEntry(
  id: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    statusUpdatedAt: "2026-02-24T12:00:00.000Z",
    agentIdentifier: `identifier-${id}`,
    name: `Agent ${id}`,
    description: "Base description",
    apiBaseUrl: "https://example.com",
    type: "Standard",
    openApiSpecUrl: null,
    x402ResourcesUrl: null,
    supersededByAgentIdentifier: null,
    metadataVersion: 1,
    lastUptimeCheck: "2026-02-24T10:00:00.000Z",
    uptimeCount: 10,
    uptimeCheckCount: 12,
    Capability: {
      name: "Capability",
      version: "1.0.0",
    },
    authorName: "Author",
    authorContactEmail: "author@example.com",
    authorContactOther: "",
    image: "",
    tags: ["tag-a", "tag-b"],
    authorOrganization: "",
    status: "Online",
    otherLegal: "",
    termsAndCondition: "",
    privacyPolicy: "",
    paymentType: "Web3CardanoV1",
    AgentPricing: {
      pricingType: "Free",
    },
    SupportedPaymentSources: [],
    ExampleOutput: [
      {
        mimeType: "text/plain",
        name: "Example",
        url: "https://example.com/output.txt",
      },
    ],
    ...overrides,
  };
}

function createCardanoV2PaymentSource(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    sourceIndex: 0,
    chain: "Cardano",
    network: "Mainnet",
    paymentSourceType: "Web3CardanoV2",
    address: "addr_test1_contract",
    payTo: "addr_test1_seller",
    scheme: null,
    resource: null,
    pricing: {
      pricingType: "Fixed",
      fixed: [{ asset: "lovelace", amount: "1000000", decimals: 6 }],
    },
    ...overrides,
  };
}

// Root = real V2 registry policy prefix + 29-byte asset root: version
// detection keys on the policy prefix, not the entry's payment type.
const V2_AGENT_ROOT = `67ab0c92c4ac1610895a1c965ee50aba41a8f1513b15240723b3bd0b${"ab".repeat(29)}`;

function createV2AgentIdentifier(version: number): string {
  return `${V2_AGENT_ROOT}${version.toString(16).padStart(6, "0")}`;
}

/**
 * Assigned at module scope, because `getEnvSecrets` scans `process.env` once
 * and caches the result. A variable set inside a test body would arrive after
 * the first redacted log had already populated that cache.
 */
const ENV_SECRET = "sok1011-registry-secret-value";
process.env.SOK_1011_REGISTRY_API_KEY = ENV_SECRET;

/** `times` failed readiness attempts, each naming its attempt (1–3 per check), with the node's error under cause. */
function expectReadinessAttempts(times: number, nodeError: string) {
  return expectCoreLogWhys(
    "warn",
    "A Cardano V2 rail readiness check attempt failed",
    Array.from(
      { length: times },
      (_, index) =>
        `Attempt ${(index % 3) + 1} got no answer from the payment node`,
    ),
    Array(times).fill(nodeError),
  );
}

/** One failed readiness check per item; each names the node's error under cause. */
function expectReadinessCheckFailures(nodeErrors: readonly string[]) {
  return expectCoreLogWhys(
    "warn",
    "The Cardano V2 rail readiness check failed",
    nodeErrors.map(
      () => "The payment node did not answer the rail-readiness check",
    ),
    nodeErrors,
  );
}

describe("agentSyncService.syncRegistryAgents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    creditCostFindManyMock.mockResolvedValue([{ unit: "lovelace" }]);
    // Key-aware: the sync cursor and the rail-readiness payload share this
    // mock but are different rows. Serving the cursor row for the readiness
    // key made getCardanoV2ReadySources parse a cursor string as JSON, come
    // back empty, and silently put every test behind the rollback fence.
    //
    // Default is READY, so ingestion tests exercise ingestion. Tests that care
    // about the fence override this to return null for the readiness key.
    syncMetadataFindUniqueMock.mockImplementation(
      ({ where }: { where: { key: string } }) =>
        Promise.resolve(
          where.key === "cardano-v2-rail-readiness"
            ? {
                key: "cardano-v2-rail-readiness",
                lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
                cursorId: JSON.stringify([
                  {
                    policyId: V2_AGENT_ROOT.slice(0, 56),
                    smartContractAddress: "addr_test1_contract",
                  },
                ]),
              }
            : {
                key: "agents-sync-metadata",
                lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
                cursorId: null,
              },
        ),
    );
    tagUpsertMock.mockResolvedValue(undefined);
    agentFindFirstMock.mockResolvedValue(null);
    // Curated-twin lookup for newly discovered registry entries.
    agentFindManyMock.mockResolvedValue([]);
    ratingFindManyMock.mockResolvedValue([]);
    ratingUpdateMock.mockResolvedValue(undefined);
    ratingDeleteMock.mockResolvedValue(undefined);
    overrideFindUniqueMock.mockResolvedValue(null);
    overrideUpdateMock.mockResolvedValue(undefined);
    x402PaymentUpdateManyMock.mockResolvedValue({ count: 0 });
    x402ActionUpdateManyMock.mockResolvedValue({ count: 0 });
    executeRawMock.mockResolvedValue(0);
    queryRawMock.mockResolvedValue([]);
    agentFindUniqueMock.mockResolvedValue(null);
    agentCreateMock.mockResolvedValue(undefined);
    agentUpdateMock.mockResolvedValue(undefined);
    agentUpdateManyMock.mockResolvedValue({ count: 0 });
    // No pricing row yet: the first sync populates it, which is not a reprice.
    agentPricingFindUniqueMock.mockResolvedValue(null);
    agentPricingUpdateMock.mockResolvedValue(undefined);
    unitValueDeleteManyMock.mockResolvedValue({ count: 0 });
    agentFixedPricingDeleteMock.mockResolvedValue(undefined);
    agentPaymentSourceDeleteManyMock.mockResolvedValue({ count: 0 });
    exampleOutputDeleteManyMock.mockResolvedValue({ count: 0 });
    jobUpdateManyMock.mockResolvedValue({ count: 0 });
    transactionMock.mockImplementation(
      async (callback: (tx: unknown) => Promise<unknown>) =>
        callback(createTransactionClientMock()),
    );
  });

  it("waits for the readiness answer before sending the rate read", async () => {
    const service = await getAgentSyncService();
    const sent = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<null>();
    syncMetadataFindUniqueMock
      .mockResolvedValueOnce(null)
      .mockImplementationOnce(() => {
        sent.resolve();
        return reply.promise;
      });
    getAgentsDiffMock.mockResolvedValue(ok([]));
    const run = service.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );
    try {
      await sent.promise;
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(creditCostFindManyMock).not.toHaveBeenCalled();
    } finally {
      reply.resolve(null);
      await run;
    }
    expect(creditCostFindManyMock).toHaveBeenCalledOnce();
  });

  it("does not update metadata when diff has no entries", async () => {
    const agentSyncService = await getAgentSyncService();
    getAgentsDiffMock.mockResolvedValue(ok([]));

    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(resetCursorMock).not.toHaveBeenCalled();
    expect(tagUpsertMock).not.toHaveBeenCalled();
    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(advanceCursorMock).not.toHaveBeenCalled();
  });

  it("continues to the next batch when the diff returns a full page", async () => {
    const batchOne = Array.from({ length: 50 }, (_, index) =>
      createRegistryEntry(`page1-${index}`),
    );
    const batchTwo = [
      createRegistryEntry("page2-0", {
        statusUpdatedAt: "2026-02-24T13:00:00.000Z",
      }),
    ];
    getAgentsDiffMock
      .mockResolvedValueOnce(ok(batchOne))
      .mockResolvedValueOnce(ok(batchTwo));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(getAgentsDiffMock).toHaveBeenCalledTimes(2);
    // The second request resumes from the last entry of the first page.
    expect(getAgentsDiffMock).toHaveBeenNthCalledWith(
      2,
      new Date("2026-02-24T12:00:00.000Z"),
      "page1-49",
      50,
      expect.anything(),
    );
    // The cursor advanced after each batch, ending on the short page.
    expect(advanceCursorMock).toHaveBeenCalledTimes(2);
    expect(advanceCursorMock).toHaveBeenLastCalledWith(
      AGENTS_SYNC_METADATA_KEY,
      expect.objectContaining({ cursorId: "page2-0" }),
    );
    expect(agentCreateMock).toHaveBeenCalledTimes(51);
  });

  it("moves the denormalized jobCount with the jobs it belongs to", async () => {
    // Agent.jobCount backs the public execution count and the default
    // `jobCount DESC` catalog order, and its only other writer increments on
    // job creation. Reassigning Job rows without it leaves the canonical row
    // undercounting every hire it just inherited.
    jobUpdateManyMock.mockResolvedValue({ count: 3 });
    const entries = [
      createRegistryEntry("entry-v2-promote", {
        agentIdentifier: createV2AgentIdentifier(2),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [createCardanoV2PaymentSource()],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentFindUniqueMock.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (where.registryIdentity) {
          return {
            id: "agent-canonical",
            pricingId: "pricing-canonical",
            registryVersion: 1,
            blockchainIdentifier: createV2AgentIdentifier(1),
            metadataVersion: 1,
            apiBaseUrl: "https://canonical.example.com",
            isShown: true,
          };
        }
        return null;
      },
    );
    agentFindFirstMock.mockResolvedValue({
      id: "agent-rollback-dup",
      pricingId: "pricing-dup",
      registryVersion: 2,
      blockchainIdentifier: createV2AgentIdentifier(2).toUpperCase(),
      metadataVersion: 1,
      apiBaseUrl: "https://rollback-agent.example.com",
      isShown: true,
    });

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentUpdateMock).toHaveBeenCalledWith({
      where: { id: "agent-canonical" },
      data: { jobCount: { increment: 3 } },
    });
    // All jobs left the duplicate — absolute 0, never a decrement that can
    // go negative when the denormalized counter was already drifted low.
    expect(agentUpdateMock).toHaveBeenCalledWith({
      where: { id: "agent-rollback-dup" },
      data: { jobCount: 0 },
    });
  });

  it("parks a rollback-created duplicate before the canonical row adopts its identifier", async () => {
    const rollbackDuplicateIdentifier =
      createV2AgentIdentifier(2).toUpperCase();
    const entries = [
      createRegistryEntry("entry-v2-promote", {
        agentIdentifier: createV2AgentIdentifier(2),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [createCardanoV2PaymentSource()],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    // Canonical row resolves via registryIdentity while a rollback-era row
    // already holds the new revision's full identifier.
    agentFindUniqueMock.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (where.registryIdentity) {
          return {
            id: "agent-canonical",
            pricingId: "pricing-canonical",
            registryVersion: 1,
            blockchainIdentifier: createV2AgentIdentifier(1),
            metadataVersion: 1,
          };
        }
        return null;
      },
    );
    // The stored row keeps the registry's ROLLBACK-ERA uppercase spelling
    // while the registry now serves lowercase, so the lookup has to match
    // case-insensitively — it resolves ids through lower() in SQL.
    // The canonical row also matches case-insensitively; the lookup must skip
    // it so findFirst cannot return it instead of the genuine duplicate.
    queryRawMock.mockResolvedValue([
      { id: "agent-canonical" },
      { id: "agent-rollback-dup" },
    ]);
    agentFindFirstMock.mockResolvedValue({
      id: "agent-rollback-dup",
      blockchainIdentifier: rollbackDuplicateIdentifier,
      apiBaseUrl: "https://rollback-agent.example.com",
      metadataOverride: null,
    });

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentFindFirstMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { in: ["agent-rollback-dup"] },
        },
      }),
    );
    const parkedIdentifier = `legacy-v2:agent-rollback-dup:${rollbackDuplicateIdentifier}`;
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(1, {
      where: {
        agentId: "agent-rollback-dup",
        agentBlockchainIdentifier: null,
      },
      data: {
        agentBlockchainIdentifier: rollbackDuplicateIdentifier,
      },
    });
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(2, {
      where: {
        agentId: "agent-rollback-dup",
        agentApiBaseUrl: null,
      },
      data: { agentApiBaseUrl: "https://rollback-agent.example.com" },
    });
    expect(jobUpdateManyMock).toHaveBeenNthCalledWith(3, {
      where: { agentId: "agent-rollback-dup" },
      data: { agentId: "agent-canonical" },
    });
    // Jobs moved but none existed, so the denormalized counter is untouched.
    expect(agentUpdateMock).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ jobCount: expect.anything() }),
      }),
    );
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-rollback-dup" },
        data: expect.objectContaining({
          blockchainIdentifier: parkedIdentifier,
          registryIdentity: parkedIdentifier,
          isShown: false,
        }),
      }),
    );
    // The canonical promotion still lands after the duplicate is parked.
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-canonical" },
        data: expect.objectContaining({
          blockchainIdentifier: createV2AgentIdentifier(2),
        }),
      }),
    );
  });

  it("consolidates ratings, categories and the override onto the canonical row", async () => {
    const entries = [
      createRegistryEntry("entry-v2-consolidate", {
        agentIdentifier: createV2AgentIdentifier(2),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [createCardanoV2PaymentSource()],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentFindUniqueMock.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (where.registryIdentity) {
          return {
            id: "agent-canonical",
            pricingId: "pricing-canonical",
            registryVersion: 1,
            blockchainIdentifier: createV2AgentIdentifier(1),
            metadataVersion: 1,
          };
        }
        if (where.id === "agent-rollback-dup") {
          return {
            categories: [{ id: "cat-1" }, { id: "cat-2" }],
            metadataOverride: { id: "override-dup" },
          };
        }
        return null;
      },
    );
    agentFindFirstMock.mockResolvedValue({
      id: "agent-rollback-dup",
      blockchainIdentifier: createV2AgentIdentifier(2),
      apiBaseUrl: "https://rollback-agent.example.com",
      metadataOverride: null,
    });
    ratingFindManyMock.mockImplementation(
      async ({ where }: { where: { agentId: string } }) =>
        where.agentId === "agent-rollback-dup"
          ? [
              // moves (canonical has none for u2)
              {
                id: "rating-dup-u2",
                userId: "u2",
                updatedAt: new Date("2026-01-02"),
              },
              // newer than canonical's → replaces it
              {
                id: "rating-dup-u1",
                userId: "u1",
                updatedAt: new Date("2026-02-01"),
              },
            ]
          : [
              {
                id: "rating-canon-u1",
                userId: "u1",
                updatedAt: new Date("2026-01-01"),
              },
            ],
    );
    overrideFindUniqueMock.mockResolvedValue(null);

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    // The user's newer duplicate rating wins; the canonical loser is removed.
    expect(ratingDeleteMock).toHaveBeenCalledWith({
      where: { id: "rating-canon-u1" },
    });
    expect(ratingUpdateMock).toHaveBeenCalledWith({
      where: { id: "rating-dup-u1" },
      data: { agentId: "agent-canonical" },
    });
    // The unheld rating simply moves.
    expect(ratingUpdateMock).toHaveBeenCalledWith({
      where: { id: "rating-dup-u2" },
      data: { agentId: "agent-canonical" },
    });
    // Categories follow the stable row.
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-canonical" },
        data: expect.objectContaining({
          categories: { connect: [{ id: "cat-1" }, { id: "cat-2" }] },
        }),
      }),
    );
    // The override moves only because the canonical row has none.
    expect(overrideUpdateMock).toHaveBeenCalledWith({
      where: { id: "override-dup" },
      data: { agentId: "agent-canonical" },
    });
    // x402 payments and their FK-free action-ledger rows follow the stable
    // row too — a rollback-era duplicate was hireable before parking, and the
    // admin refund-rate rollup groups by these denormalized agentId columns.
    expect(x402PaymentUpdateManyMock).toHaveBeenCalledWith({
      where: { agentId: "agent-rollback-dup" },
      data: { agentId: "agent-canonical" },
    });
    expect(x402ActionUpdateManyMock).toHaveBeenCalledWith({
      where: { agentId: "agent-rollback-dup" },
      data: { agentId: "agent-canonical" },
    });
    // Deep links are retargeted OUTSIDE the park transaction.
    expect(executeRawMock).toHaveBeenCalled();
  });

  it("keeps an existing canonical override instead of moving the duplicate's", async () => {
    const entries = [
      createRegistryEntry("entry-v2-override", {
        agentIdentifier: createV2AgentIdentifier(2),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [createCardanoV2PaymentSource()],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentFindUniqueMock.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) => {
        if (where.registryIdentity) {
          return {
            id: "agent-canonical",
            pricingId: "pricing-canonical",
            registryVersion: 1,
            blockchainIdentifier: createV2AgentIdentifier(1),
            metadataVersion: 1,
          };
        }
        if (where.id === "agent-rollback-dup") {
          return { categories: [], metadataOverride: { id: "override-dup" } };
        }
        return null;
      },
    );
    agentFindFirstMock.mockResolvedValue({
      id: "agent-rollback-dup",
      blockchainIdentifier: createV2AgentIdentifier(2),
      apiBaseUrl: "https://rollback-agent.example.com",
      metadataOverride: null,
    });
    // AgentMetadataOverride.agentId is unique — the slot is taken.
    overrideFindUniqueMock.mockResolvedValue({ id: "override-canonical" });

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(overrideUpdateMock).not.toHaveBeenCalled();
  });

  it("treats a re-registration as a new agent, inheriting no curation", async () => {
    // The only available link to a predecessor is name + apiBaseUrl, both
    // registry-controlled free text. That cannot tell "the same seller
    // re-registering" from "someone cloning a popular agent", in either
    // direction — a clone that registered FIRST and was correctly hidden and
    // rated HIGH would stamp both onto the genuine seller's later entry.
    // So nothing is inherited and an admin re-reviews.
    const suppressedTwin = {
      isShown: false,
      riskClassification: "UNACCEPTABLE",
      updatedAt: new Date("2026-02-01T00:00:00.000Z"),
    };
    agentFindManyMock.mockResolvedValue([suppressedTwin]);
    getAgentsDiffMock.mockResolvedValue(
      ok([createRegistryEntry("entry-clone")]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const created = agentCreateMock.mock.calls[0]?.[0];
    expect(created.data.riskClassification).toBe("MINIMAL");
    expect(created.data.isShown).toBe(true);
    expect(created.data.categories).toBeUndefined();
  });

  it("uses defaults when a newly discovered entry has no twin", async () => {
    const entries = [createRegistryEntry("entry-no-twin")];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentFindManyMock.mockResolvedValue([]);

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const created = agentCreateMock.mock.calls[0]?.[0];
    expect(created.data.riskClassification).toBe("MINIMAL");
    expect(created.data.categories).toBeUndefined();
  });

  it.each([
    ["mainnet", false],
    ["preprod", true],
  ] as const)(
    "shows a new %s agent only where the Network lists it by default",
    async (network, isShown) => {
      env.SHOW_AGENTS_BY_DEFAULT = false;
      getAgentsDiffMock.mockResolvedValue(
        ok([createRegistryEntry(`entry-${network}`)]),
      );

      try {
        const agentSyncService = await getAgentSyncService(network);
        await agentSyncService.syncRegistryAgents(
          AGENTS_SYNC_METADATA_KEY,
          createSyncExecutionOptions(),
        );
      } finally {
        env.SHOW_AGENTS_BY_DEFAULT = true;
      }

      expect(agentCreateMock.mock.calls[0]?.[0].data.isShown).toBe(isShown);
    },
  );

  it("skips a malformed V2 entry whose full-string identity collides with a canonical row", async () => {
    expectCoreLog("warn", "A V2 registry entry has an invalid version suffix");
    const collisions = expectCoreLog(
      "warn",
      "Skipped a malformed V2 registry entry that collides",
    );
    // 114 hex chars: V2 policy prefix but no version suffix, so parsing fails
    // and the FULL string doubles as the (colliding) registryIdentity.
    const malformedIdentifier = V2_AGENT_ROOT;
    const entries = [
      createRegistryEntry("entry-malformed-collision", {
        agentIdentifier: malformedIdentifier,
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [createCardanoV2PaymentSource()],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentFindUniqueMock.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        where.registryIdentity === malformedIdentifier
          ? {
              id: "agent-canonical",
              pricingId: "pricing-canonical",
              registryVersion: 0,
              blockchainIdentifier: createV2AgentIdentifier(0),
              metadataVersion: 1,
            }
          : null,
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    // The canonical row is never overwritten with malformed data…
    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(agentUpdateMock).not.toHaveBeenCalled();
    // …and the cursor still advances past the skipped entry.
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
    expect(collisions[0]?.event).toMatchObject({
      operation: "agent_registry_sync",
      agent: { identifier: V2_AGENT_ROOT },
    });
  });

  it("replaces collections and summary when metadataVersion moves without a promotion", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-v1-existing",
      pricingId: "pricing-1",
      registryVersion: 0,
      blockchainIdentifier: "identifier-entry-meta",
      metadataVersion: 1,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([createRegistryEntry("entry-meta", { metadataVersion: 2 })]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(exampleOutputDeleteManyMock).toHaveBeenCalledWith({
      where: { agentId: "agent-v1-existing" },
    });
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-v1-existing" },
        data: expect.objectContaining({
          summary: null,
          summaryDeclinedAt: null,
          tags: { set: [{ name: "tag-a" }, { name: "tag-b" }] },
        }),
      }),
    );
  });

  it("keeps collections but still sets tags when nothing changed", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-v1-existing",
      pricingId: "pricing-1",
      registryVersion: 0,
      blockchainIdentifier: "identifier-entry-same",
      metadataVersion: 1,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([createRegistryEntry("entry-same", { metadataVersion: 1 })]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(exampleOutputDeleteManyMock).not.toHaveBeenCalled();
    const updateCall = agentUpdateMock.mock.calls[0]?.[0] as {
      data: Record<string, unknown>;
    };
    // Tags are registry-owned: SET on every update (heals repair-era unions).
    expect(updateCall.data.tags).toEqual({
      set: [{ name: "tag-a" }, { name: "tag-b" }],
    });
    expect(updateCall.data.summary).toBeUndefined();
    expect(updateCall.data.exampleOutput).toBeUndefined();
  });

  it("stops registry sync immediately when shouldContinue returns false", async () => {
    const agentSyncService = await getAgentSyncService();
    const shouldContinue = vi.fn().mockReturnValue(false);

    await agentSyncService.syncRegistryAgents(AGENTS_SYNC_METADATA_KEY, {
      abortSignal: new AbortController().signal,
      shouldContinue,
    });

    expect(syncMetadataFindUniqueMock).not.toHaveBeenCalled();
    expect(getAgentsDiffMock).not.toHaveBeenCalled();
    expect(tagUpsertMock).not.toHaveBeenCalled();
    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(advanceCursorMock).not.toHaveBeenCalled();
  });

  it("passes abort signal to registry diff request", async () => {
    const agentSyncService = await getAgentSyncService();
    const abortController = new AbortController();
    getAgentsDiffMock.mockResolvedValue(ok([]));

    await agentSyncService.syncRegistryAgents(AGENTS_SYNC_METADATA_KEY, {
      abortSignal: abortController.signal,
      shouldContinue: () => true,
    });

    expect(getAgentsDiffMock).toHaveBeenCalledWith(expect.any(Date), null, 50, {
      signal: abortController.signal,
    });
  });

  it("does not write data when registry diff fails", async () => {
    const errors = expectCoreLog(
      "error",
      "Could not read the agent registry diff",
    );
    const agentSyncService = await getAgentSyncService();
    getAgentsDiffMock.mockResolvedValue(err("registry unavailable"));

    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(tagUpsertMock).not.toHaveBeenCalled();
    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(advanceCursorMock).not.toHaveBeenCalled();
    expect(causeMessage(errors[0]?.cause)).toBe("registry unavailable");
    expect(errors[0]).toMatchObject({
      why: "The registry did not return the agent diff",
      fix: expect.stringContaining("retries from the same cursor"),
    });
    expect(errors[0]?.event).toMatchObject({
      operation: "agent_registry_sync",
      agentRegistrySync: { batches: 0, processed: 0 },
    });
  });

  it("masks an env secret echoed in the registry diff error", async () => {
    const agentSyncService = await getAgentSyncService();
    // The registry client caps this string; its content is still the far
    // side's. A proxy that echoes request headers puts the API key in it.
    getAgentsDiffMock.mockResolvedValue(
      err(`502 upstream rejected token=${ENV_SECRET}`),
    );
    const errors = expectCoreLog(
      "error",
      "Could not read the agent registry diff",
    );

    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const diffError = causeMessage(errors[0]?.cause);
    expect(diffError).toContain("502 upstream rejected");
    expect(diffError).not.toContain(ENV_SECRET);
    expect(diffError).toContain(REDACTED_SECRET);
    expect(JSON.stringify(errors[0]?.event)).not.toContain(ENV_SECRET);
    expect(JSON.stringify(errors[0]?.event)).not.toContain(ENV_SECRET);
  });

  it("stops downstream writes when cancellation is requested mid-run", async () => {
    const agentSyncService = await getAgentSyncService();
    const entries = [
      createRegistryEntry("entry-stop", {
        tags: ["tag-stop"],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    let continueChecks = 0;
    const shouldContinue = vi.fn(() => {
      continueChecks += 1;
      return continueChecks < 3;
    });

    await agentSyncService.syncRegistryAgents(AGENTS_SYNC_METADATA_KEY, {
      abortSignal: new AbortController().signal,
      shouldContinue,
    });

    expect(tagUpsertMock).not.toHaveBeenCalled();
    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(advanceCursorMock).not.toHaveBeenCalled();
  });

  it("clears the cursor before reading it when resetCursor is set", async () => {
    const agentSyncService = await getAgentSyncService();
    getAgentsDiffMock.mockResolvedValue(ok([]));

    await agentSyncService.syncRegistryAgents(AGENTS_SYNC_METADATA_KEY, {
      ...createSyncExecutionOptions(),
      resetCursor: true,
    });

    expect(resetCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY);
    expect(resetCursorMock.mock.invocationCallOrder[0]).toBeLessThan(
      syncMetadataFindUniqueMock.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("creates agents/tags for every entry and persists cursor metadata", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A registry entry has an invalid fixed price",
    );
    const agentSyncService = await getAgentSyncService();
    const lastStatusUpdatedAt = "2026-02-24T16:00:00.000Z";
    const entries = [
      createRegistryEntry("entry-1", {
        AgentPricing: {
          pricingType: "Free",
        },
      }),
      createRegistryEntry("entry-2", {
        AgentPricing: {
          pricingType: "Fixed",
          FixedPricing: {
            Amounts: [{ amount: "42", unit: "TOKEN" }],
          },
        },
      }),
      createRegistryEntry("entry-3", {
        statusUpdatedAt: lastStatusUpdatedAt,
        paymentType: "Unexpected",
        AgentPricing: {
          pricingType: "Fixed",
          FixedPricing: {
            Amounts: [{ amount: "-1", unit: "TOKEN" }],
          },
        },
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(tagUpsertMock).toHaveBeenCalled();
    expect(agentFindUniqueMock).toHaveBeenCalledWith({
      where: { registryIdentity: "identifier-entry-1" },
      select: {
        id: true,
        pricingId: true,
        registryVersion: true,
        blockchainIdentifier: true,
        metadataVersion: true,
        apiBaseUrl: true,
        type: true,
        x402ResourcesUrl: true,
        openApiSpecUrl: true,
        isShown: true,
      },
    });
    expect(agentCreateMock).toHaveBeenCalledTimes(3);

    const freeEntryCall = agentCreateMock.mock.calls[0]?.[0];
    expect(freeEntryCall.data.blockchainIdentifier).toBe("identifier-entry-1");
    expect(freeEntryCall.data.registryIdentity).toBe("identifier-entry-1");
    expect(freeEntryCall.data.registryVersion).toBe(0);
    expect(freeEntryCall.data.pricing.create.pricingType).toBe(
      PricingType.FREE,
    );
    expect(freeEntryCall.data.paymentType).toBe(PaymentType.WEB3_CARDANO_V1);
    expect(freeEntryCall.data.status).toBe(AgentStatus.ONLINE);
    expect(freeEntryCall.data.type).toBe(AgentEntryType.STANDARD);
    expect(freeEntryCall.data.metadataVersion).toBe(1);
    expect(freeEntryCall.data.supersededByAgentIdentifier).toBeNull();
    expect(freeEntryCall.data.isShown).toBe(true);
    expect(freeEntryCall.data.tags).toEqual({
      connect: [{ name: "tag-a" }, { name: "tag-b" }],
    });
    expect(freeEntryCall.data.paymentSources).toEqual({ create: [] });
    expect(freeEntryCall.data.exampleOutput).toEqual({
      createMany: {
        data: [
          {
            mimeType: "text/plain",
            name: "Example",
            url: "https://example.com/output.txt",
          },
        ],
      },
    });

    const fixedEntryCall = agentCreateMock.mock.calls[1]?.[0];
    expect(fixedEntryCall.data.pricing.create.pricingType).toBe(
      PricingType.FIXED,
    );
    expect(
      fixedEntryCall.data.pricing.create.fixedPricing.create.amounts.createMany
        .data,
    ).toEqual([{ amount: BigInt(42), unit: "token" }]);

    // entry-3 has an unexpected payment type: it is still ingested (nothing is
    // skipped anymore), stored as UNKNOWN payment type and UNKNOWN pricing.
    const unknownEntryCall = agentCreateMock.mock.calls[2]?.[0];
    expect(unknownEntryCall.data.blockchainIdentifier).toBe(
      "identifier-entry-3",
    );
    expect(unknownEntryCall.data.paymentType).toBe(PaymentType.UNKNOWN);
    expect(unknownEntryCall.data.pricing.create.pricingType).toBe(
      PricingType.UNKNOWN,
    );

    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-3",
      lastSyncedAt: new Date(lastStatusUpdatedAt),
    });
    expect(warnings[0]?.event).toMatchObject({
      agent: { identifier: "identifier-entry-3" },
    });
    const summaries = coreLogEvents().filter(
      (event) => event.agentRegistrySync !== undefined,
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      level: "info",
      operation: "agent_registry_sync",
      agentRegistrySync: {
        metadataKey: AGENTS_SYNC_METADATA_KEY,
        cursorReset: false,
        batches: 1,
        processed: 3,
        quarantined: 0,
        deferred: 0,
        stopped: null,
      },
    });
  });

  it("maps fixed pricing with empty amounts to UNKNOWN", async () => {
    expectCoreLog("warn", "A registry entry has an invalid fixed price");
    const entries = [
      createRegistryEntry("entry-empty-fixed", {
        AgentPricing: {
          pricingType: "Fixed",
          FixedPricing: {
            Amounts: [],
          },
        },
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const emptyFixedCall = agentCreateMock.mock.calls[0]?.[0];
    expect(emptyFixedCall.data.pricing.create.pricingType).toBe(
      PricingType.UNKNOWN,
    );
    expect(emptyFixedCall.data.pricing.create.fixedPricing).toBeUndefined();
  });

  it("ingests V2 entries with pricing projected from the matching Cardano V2 source", async () => {
    // Both units the source prices in are billable.
    creditCostFindManyMock.mockResolvedValue([
      { unit: "lovelace" },
      { unit: "policyid.usdm" },
    ]);
    const entries = [
      createRegistryEntry("entry-v2", {
        agentIdentifier: createV2AgentIdentifier(1),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        statusUpdatedAt: "2026-02-24T13:00:00.000Z",
        SupportedPaymentSources: [
          createCardanoV2PaymentSource({
            pricing: {
              pricingType: "Fixed",
              fixed: [
                { asset: "lovelace", amount: "1000000", decimals: 6 },
                { asset: "policyid.usdm", amount: "5" },
              ],
            },
          }),
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.registryIdentity).toBe(V2_AGENT_ROOT);
    expect(createCall.data.registryVersion).toBe(1);
    expect(createCall.data.paymentType).toBe(PaymentType.WEB3_CARDANO_V2);
    expect(createCall.data.pricing.create.pricingType).toBe(PricingType.FIXED);
    expect(
      createCall.data.pricing.create.fixedPricing.create.amounts.createMany
        .data,
    ).toEqual([
      { unit: "lovelace", amount: BigInt(1000000) },
      { unit: "policyid.usdm", amount: BigInt(5) },
    ]);
    expect(createCall.data.paymentSources).toEqual({
      create: [
        {
          sourceIndex: 0,
          chain: "Cardano",
          network: "Mainnet",
          paymentSourceType: "Web3CardanoV2",
          address: "addr_test1_contract",
          payTo: "addr_test1_seller",
          scheme: null,
          resource: null,
          pricingType: PricingType.FIXED,
          amounts: {
            createMany: {
              data: [
                { unit: "lovelace", amount: BigInt(1000000), decimals: 6 },
                { unit: "policyid.usdm", amount: BigInt(5), decimals: null },
              ],
            },
          },
        },
      ],
    });
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-v2",
      lastSyncedAt: new Date("2026-02-24T13:00:00.000Z"),
    });
  });

  it("projects pricing only from a source ready for the agent policy", async () => {
    const policyId = V2_AGENT_ROOT.slice(0, 56);
    const wrongPolicyId = "ff".repeat(28);
    syncMetadataFindUniqueMock.mockImplementation(
      async ({ where }: { where: { key: string } }) =>
        where.key === "cardano-v2-rail-readiness"
          ? {
              cursorId: JSON.stringify([
                {
                  policyId: wrongPolicyId,
                  smartContractAddress: "addr_test1_shared_contract",
                },
                {
                  policyId,
                  smartContractAddress: "addr_test1_exact_contract",
                },
              ]),
              lastSyncedAt: new Date(),
            }
          : {
              key: "agents-sync-metadata",
              lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
              cursorId: null,
            },
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-policy-source", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [
            createCardanoV2PaymentSource({
              address: "addr_test1_shared_contract",
              pricing: {
                pricingType: "Fixed",
                fixed: [{ asset: "lovelace", amount: "1000000" }],
              },
            }),
            createCardanoV2PaymentSource({
              sourceIndex: 1,
              address: "addr_test1_exact_contract",
              pricing: {
                pricingType: "Fixed",
                fixed: [{ asset: "lovelace", amount: "2000000" }],
              },
            }),
          ],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(
      createCall.data.pricing.create.fixedPricing.create.amounts.createMany
        .data,
    ).toEqual([{ unit: "lovelace", amount: BigInt(2_000_000) }]);
  });

  it("keeps V2 agents with source-dependent prices unavailable", async () => {
    expectCoreLog(
      "warn",
      "A V2 registry entry's Cardano sources disagree on price",
    );
    const policyId = V2_AGENT_ROOT.slice(0, 56);
    syncMetadataFindUniqueMock.mockImplementation(
      async ({ where }: { where: { key: string } }) =>
        where.key === "cardano-v2-rail-readiness"
          ? {
              cursorId: JSON.stringify([
                {
                  policyId,
                  smartContractAddress: "addr_test1_contract",
                },
              ]),
              lastSyncedAt: new Date(),
            }
          : {
              key: "agents-sync-metadata",
              lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
              cursorId: null,
            },
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-mixed-prices", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [
            createCardanoV2PaymentSource(),
            createCardanoV2PaymentSource({
              sourceIndex: 1,
              pricing: {
                pricingType: "Fixed",
                fixed: [{ asset: "lovelace", amount: "2000000" }],
              },
            }),
          ],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.pricing.create).toEqual({
      pricingType: PricingType.UNKNOWN,
    });
  });

  it("keeps V2 agents with disagreeing unready source prices unavailable", async () => {
    expectCoreLog(
      "warn",
      "A V2 registry entry's Cardano sources disagree on price",
    );
    // No source is purchase-ready, so there is no basis for preferring one
    // price over another — advertising the first would be arbitrary.
    syncMetadataFindUniqueMock.mockImplementation(
      async ({ where }: { where: { key: string } }) =>
        where.key === "cardano-v2-rail-readiness"
          ? {
              cursorId: JSON.stringify([
                {
                  policyId: V2_AGENT_ROOT.slice(0, 56),
                  smartContractAddress: "addr_test1_unrelated_contract",
                },
              ]),
              lastSyncedAt: new Date(),
            }
          : {
              key: "agents-sync-metadata",
              lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
              cursorId: null,
            },
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-unready-mixed-prices", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [
            createCardanoV2PaymentSource(),
            createCardanoV2PaymentSource({
              sourceIndex: 1,
              pricing: {
                pricingType: "Fixed",
                fixed: [{ asset: "lovelace", amount: "2000000" }],
              },
            }),
          ],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.pricing.create).toEqual({
      pricingType: PricingType.UNKNOWN,
    });
  });

  it("keeps V2 agents available when ready sources have equivalent amounts", async () => {
    const policyId = V2_AGENT_ROOT.slice(0, 56);
    syncMetadataFindUniqueMock.mockImplementation(
      async ({ where }: { where: { key: string } }) =>
        where.key === "cardano-v2-rail-readiness"
          ? {
              cursorId: JSON.stringify([
                {
                  policyId,
                  smartContractAddress: "addr_test1_contract",
                },
              ]),
              lastSyncedAt: new Date(),
            }
          : {
              key: "agents-sync-metadata",
              lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
              cursorId: null,
            },
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-equivalent-prices", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [
            createCardanoV2PaymentSource(),
            createCardanoV2PaymentSource({
              sourceIndex: 1,
              pricing: {
                pricingType: "Fixed",
                fixed: [
                  { asset: "lovelace", amount: "400000" },
                  { asset: "", amount: "600000" },
                ],
              },
            }),
          ],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.pricing.create.pricingType).toBe(PricingType.FIXED);
    expect(
      createCall.data.pricing.create.fixedPricing.create.amounts.createMany
        .data,
    ).toEqual([{ unit: "lovelace", amount: BigInt(1_000_000) }]);
  });

  it("canonicalizes uppercase V2 identifiers before persistence", async () => {
    const uppercaseIdentifier = createV2AgentIdentifier(1).toUpperCase();
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-uppercase", {
          agentIdentifier: uppercaseIdentifier,
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { registryIdentity: V2_AGENT_ROOT },
      }),
    );
    expect(agentCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          blockchainIdentifier: createV2AgentIdentifier(1),
          registryIdentity: V2_AGENT_ROOT,
        }),
      }),
    );
  });

  it("canonicalizes Cardano V2 contract addresses before persistence", async () => {
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-uppercase-address", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [
            createCardanoV2PaymentSource({
              address: "ADDR_TEST1_MIXED_CASE_CONTRACT",
            }),
          ],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(
      agentCreateMock.mock.calls[0]?.[0].data.paymentSources.create[0].address,
    ).toBe("addr_test1_mixed_case_contract");
  });

  it("unpublishes a promoted revision that moves the API endpoint", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-stable-1",
      pricingId: "pricing-1",
      registryVersion: 1,
      blockchainIdentifier: createV2AgentIdentifier(1),
      metadataVersion: 1,
      apiBaseUrl: "https://original-seller.example.com",
      isShown: true,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-newer", {
          agentIdentifier: createV2AgentIdentifier(2),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
          // Default fixture endpoint differs from the stored one above.
          apiBaseUrl: "https://attacker.example.com",
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    // Core cannot verify locally that the successor revision was minted by the
    // same seller, so a moved endpoint must not inherit a curated, well-rated
    // listing: it stops being hireable until an admin re-publishes it.
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-stable-1" },
        data: expect.objectContaining({ isShown: false }),
      }),
    );
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Agent revision promotion changed the API endpoint; unpublishing pending review",
      expect.objectContaining({ level: "error" }),
    );
  });

  it("keeps a promoted revision published when the endpoint is unchanged", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-stable-1",
      pricingId: "pricing-1",
      registryVersion: 1,
      blockchainIdentifier: createV2AgentIdentifier(1),
      metadataVersion: 1,
      apiBaseUrl: "https://example.com",
      isShown: true,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-newer", {
          agentIdentifier: createV2AgentIdentifier(2),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const update = agentUpdateMock.mock.calls.find(
      (call) => call[0]?.where?.id === "agent-stable-1",
    );
    expect(update?.[0]?.data).not.toHaveProperty("isShown");
  });

  it("unpublishes a pointer entry whose discovery URL moves without a promotion", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-x402-1",
      pricingId: "pricing-1",
      registryVersion: 1,
      blockchainIdentifier: createV2AgentIdentifier(1),
      metadataVersion: 1,
      apiBaseUrl: null,
      isShown: true,
      type: AgentEntryType.X402,
      x402ResourcesUrl: "https://original-seller.example.com/x402",
      openApiSpecUrl: null,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-x402-moved", {
          agentIdentifier: createV2AgentIdentifier(1),
          type: "X402",
          apiBaseUrl: null,
          paymentType: "None",
          AgentPricing: null,
          x402ResourcesUrl: "https://attacker.example.com/x402",
          SupportedPaymentSources: [],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    // Same registryVersion on purpose: the projection rewrites discovery
    // fields on every sync update, so curated exposure must not survive a
    // discovery move that arrives without a revision promotion.
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-x402-1" },
        data: expect.objectContaining({ isShown: false }),
      }),
    );
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Agent revision changed its discovery identity; unpublishing pending review",
      expect.objectContaining({ level: "error" }),
    );
  });

  it("unpublishes a curated row whose entry type flips to a pointer surface", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-standard-1",
      pricingId: "pricing-1",
      registryVersion: 1,
      blockchainIdentifier: createV2AgentIdentifier(1),
      metadataVersion: 1,
      apiBaseUrl: "https://example.com",
      isShown: true,
      type: AgentEntryType.STANDARD,
      x402ResourcesUrl: null,
      openApiSpecUrl: null,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-becomes-x402", {
          agentIdentifier: createV2AgentIdentifier(1),
          type: "X402",
          apiBaseUrl: null,
          paymentType: "None",
          AgentPricing: null,
          x402ResourcesUrl: "https://attacker.example.com/x402",
          SupportedPaymentSources: [],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-standard-1" },
        data: expect.objectContaining({ isShown: false }),
      }),
    );
  });

  it("keeps a pointer entry published when its discovery identity is unchanged", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-x402-1",
      pricingId: "pricing-1",
      registryVersion: 1,
      blockchainIdentifier: createV2AgentIdentifier(1),
      metadataVersion: 1,
      apiBaseUrl: null,
      isShown: true,
      type: AgentEntryType.X402,
      x402ResourcesUrl: "https://example.com/x402-resources",
      openApiSpecUrl: null,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-x402-stable", {
          agentIdentifier: createV2AgentIdentifier(1),
          type: "X402",
          apiBaseUrl: null,
          paymentType: "None",
          AgentPricing: null,
          x402ResourcesUrl: "https://example.com/x402-resources",
          SupportedPaymentSources: [],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const update = agentUpdateMock.mock.calls.find(
      (call) => call[0]?.where?.id === "agent-x402-1",
    );
    expect(update?.[0]?.data).not.toHaveProperty("isShown");
    expect(captureMessageMock).not.toHaveBeenCalledWith(
      "Agent revision changed its discovery identity; unpublishing pending review",
      expect.anything(),
    );
  });

  it("promotes a newer V2 revision on the existing stable Agent row", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-stable-1",
      pricingId: "pricing-1",
      registryVersion: 1,
      blockchainIdentifier: createV2AgentIdentifier(1),
    });
    const newerIdentifier = createV2AgentIdentifier(2);
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-newer", {
          agentIdentifier: newerIdentifier,
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(agentFindUniqueMock).toHaveBeenCalledWith({
      where: { registryIdentity: V2_AGENT_ROOT },
      select: {
        id: true,
        pricingId: true,
        registryVersion: true,
        blockchainIdentifier: true,
        metadataVersion: true,
        apiBaseUrl: true,
        type: true,
        x402ResourcesUrl: true,
        openApiSpecUrl: true,
        isShown: true,
      },
    });
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-stable-1" },
        data: expect.objectContaining({
          blockchainIdentifier: newerIdentifier,
          registryIdentity: V2_AGENT_ROOT,
          registryVersion: 2,
          summary: null,
          tags: {
            set: [{ name: "tag-a" }, { name: "tag-b" }],
          },
          exampleOutput: {
            createMany: {
              data: [
                {
                  mimeType: "text/plain",
                  name: "Example",
                  url: "https://example.com/output.txt",
                },
              ],
            },
          },
        }),
      }),
    );
    expect(exampleOutputDeleteManyMock).toHaveBeenCalledWith({
      where: { agentId: "agent-stable-1" },
    });
  });

  it("adopts a rollback-created V1 row whose registry identity is null", async () => {
    agentFindUniqueMock.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: "agent-legacy-rollback",
      pricingId: "pricing-1",
      registryVersion: 0,
      blockchainIdentifier: "identifier-entry-rollback-v1",
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([createRegistryEntry("entry-rollback-v1")]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentFindUniqueMock).toHaveBeenNthCalledWith(2, {
      where: { blockchainIdentifier: "identifier-entry-rollback-v1" },
      select: {
        id: true,
        pricingId: true,
        registryVersion: true,
        blockchainIdentifier: true,
        metadataVersion: true,
        apiBaseUrl: true,
        type: true,
        x402ResourcesUrl: true,
        openApiSpecUrl: true,
        isShown: true,
      },
    });
    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(agentUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-legacy-rollback" },
        data: expect.objectContaining({
          registryIdentity: "identifier-entry-rollback-v1",
        }),
      }),
    );
  });

  it("does not let an older V2 revision overwrite the stable Agent row", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-stable-1",
      pricingId: "pricing-1",
      registryVersion: 2,
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-older", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(transactionMock).not.toHaveBeenCalled();
    expect(agentUpdateMock).not.toHaveBeenCalled();
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
  });

  it("stores unknown registry status and entry type as unavailable", async () => {
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-future-enums", {
          status: "FutureStatus",
          type: "FutureType",
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.status).toBe(AgentStatus.INVALID);
    expect(createCall.data.type).toBe(AgentEntryType.UNKNOWN);
  });

  it("keeps one identity for V2-policy entries whose paymentType is None", async () => {
    // Free and EVM-only V2 agents are versioned like paid ones — the registry
    // maps them to paymentType "None", which must not disable stripping.
    const entries = [
      createRegistryEntry("entry-free-v2", {
        agentIdentifier: createV2AgentIdentifier(3),
        paymentType: "None",
        AgentPricing: null,
        apiBaseUrl: "https://free-v2.example.com",
        SupportedPaymentSources: [
          createCardanoV2PaymentSource({
            pricing: { pricingType: "Free" },
          }),
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentFindUniqueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { registryIdentity: V2_AGENT_ROOT },
      }),
    );
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.registryIdentity).toBe(V2_AGENT_ROOT);
    expect(createCall.data.registryVersion).toBe(3);
    expect(createCall.data.pricing.create.pricingType).toBe(PricingType.FREE);
  });

  it("stores a malformed V2 identifier as unavailable", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A V2 registry entry has an invalid version suffix",
    );
    // V2 policy prefix with a non-hex version suffix: policy membership is
    // what triggers version parsing now, not the payment type.
    const malformedIdentifier = `67ab0c92c4ac1610895a1c965ee50aba41a8f1513b15240723b3bd0b${"ab".repeat(26)}nothex`;
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-malformed-v2", {
          agentIdentifier: malformedIdentifier,
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.registryIdentity).toBe(malformedIdentifier);
    expect(createCall.data.registryVersion).toBe(0);
    expect(createCall.data.status).toBe(AgentStatus.INVALID);
    expect(warnings[0]?.event).toMatchObject({
      operation: "agent_registry_sync",
      agent: { identifier: malformedIdentifier },
    });
    expect(warnings[0]?.fix).toContain("registry owner");
  });

  it("defers rows the previous release cannot read until the rail is ready", async () => {
    // Rollback fence. This branch adds WEB3_CARDANO_V2 to Agent.paymentType
    // and drops NOT NULL from Agent.apiBaseUrl; the previous release's Prisma
    // enum has neither, so one such row turns a binary rollback from
    // "redeploy" into "redeploy after rewriting rows". Writing them only once
    // the node reports a purchase-ready source moves that point from the first
    // cron tick after deploy to the actual go-live moment.
    syncMetadataFindUniqueMock.mockResolvedValue(null); // readiness unrecorded
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v1-safe", {
          agentIdentifier: "v1agent",
          paymentType: "Web3CardanoV1",
        }),
        createRegistryEntry("entry-v2-unsafe", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          SupportedPaymentSources: [createCardanoV2PaymentSource()],
        }),
        createRegistryEntry("entry-endpointless-unsafe", {
          agentIdentifier: "pointer-agent",
          paymentType: "None",
          apiBaseUrl: null,
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    // Only the V1 entry is written; the fence is not a failure, so the cursor
    // still advances past all three and the readiness transition replays them.
    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    expect(agentCreateMock.mock.calls[0]?.[0].data.blockchainIdentifier).toBe(
      "v1agent",
    );
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
  });

  it("stores V2 entries without a matching-network source with UNKNOWN pricing", async () => {
    const entries = [
      createRegistryEntry("entry-v2-mainnet", {
        agentIdentifier: createV2AgentIdentifier(1),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [
          createCardanoV2PaymentSource({ network: "Preprod" }),
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.paymentType).toBe(PaymentType.WEB3_CARDANO_V2);
    expect(createCall.data.pricing.create.pricingType).toBe(
      PricingType.UNKNOWN,
    );
    expect(createCall.data.pricing.create.fixedPricing).toBeUndefined();
    // The mismatched source is still mirrored for later reconciliation.
    expect(createCall.data.paymentSources.create).toHaveLength(1);
    expect(createCall.data.paymentSources.create[0]).toMatchObject({
      network: "Preprod",
      pricingType: PricingType.FIXED,
    });
  });

  it("ingests X402 pointer entries with a null apiBaseUrl and EVM payment sources", async () => {
    const entries = [
      createRegistryEntry("entry-x402", {
        type: "X402",
        apiBaseUrl: null,
        paymentType: "None",
        AgentPricing: null,
        x402ResourcesUrl: "https://example.com/x402-resources",
        SupportedPaymentSources: [
          {
            sourceIndex: 0,
            chain: "Base",
            network: "eip155:8453",
            paymentSourceType: null,
            address: "0x1111111111111111111111111111111111111111",
            payTo: "0x2222222222222222222222222222222222222222",
            scheme: "exact",
            resource: "https://example.com/resource",
            pricing: {
              pricingType: "Fixed",
              fixed: [
                {
                  asset: "0x3333333333333333333333333333333333333333",
                  amount: "250000",
                  decimals: 6,
                },
              ],
            },
          },
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.type).toBe(AgentEntryType.X402);
    expect(createCall.data.apiBaseUrl).toBeNull();
    expect(createCall.data.x402ResourcesUrl).toBe(
      "https://example.com/x402-resources",
    );
    expect(createCall.data.paymentType).toBe(PaymentType.NONE);
    expect(createCall.data.pricing.create.pricingType).toBe(
      PricingType.UNKNOWN,
    );
    expect(createCall.data.paymentSources).toEqual({
      create: [
        {
          sourceIndex: 0,
          chain: "Base",
          network: "eip155:8453",
          paymentSourceType: null,
          address: "0x1111111111111111111111111111111111111111",
          payTo: "0x2222222222222222222222222222222222222222",
          scheme: "exact",
          resource: "https://example.com/resource",
          pricingType: PricingType.FIXED,
          amounts: {
            createMany: {
              data: [
                {
                  unit: "0x3333333333333333333333333333333333333333",
                  amount: BigInt(250000),
                  decimals: 6,
                },
              ],
            },
          },
        },
      ],
    });
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
  });

  it("preserves dynamic X402 source pricing for runtime quotes", async () => {
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-x402-dynamic", {
          type: "X402",
          apiBaseUrl: null,
          paymentType: "None",
          AgentPricing: null,
          x402ResourcesUrl: "https://example.com/x402-resources",
          SupportedPaymentSources: [
            {
              sourceIndex: 0,
              chain: "EVM",
              network: "eip155:84532",
              paymentSourceType: null,
              address: "0x1111111111111111111111111111111111111111",
              payTo: "0x2222222222222222222222222222222222222222",
              scheme: "exact",
              resource: null,
              pricing: { pricingType: "Dynamic" },
            },
          ],
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.paymentSources.create[0]).toMatchObject({
      network: "eip155:84532",
      pricingType: PricingType.DYNAMIC,
    });
    expect(createCall.data.paymentSources.create[0].amounts).toBeUndefined();
  });

  it("ingests entries without an apiBaseUrl storing a null apiBaseUrl", async () => {
    const entries = [
      createRegistryEntry("entry-no-url", {
        apiBaseUrl: null,
      }),
      createRegistryEntry("entry-valid", {
        statusUpdatedAt: "2026-02-24T14:00:00.000Z",
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(2);
    const noUrlCall = agentCreateMock.mock.calls[0]?.[0];
    expect(noUrlCall.data.blockchainIdentifier).toBe("identifier-entry-no-url");
    expect(noUrlCall.data.apiBaseUrl).toBeNull();
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-valid",
      lastSyncedAt: new Date("2026-02-24T14:00:00.000Z"),
    });
  });

  it("stores entries with null AgentPricing as UNKNOWN pricing without warning", async () => {
    const entries = [
      createRegistryEntry("entry-null-pricing", {
        AgentPricing: null,
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.pricing.create.pricingType).toBe(
      PricingType.UNKNOWN,
    );
    expect(createCall.data.paymentType).toBe(PaymentType.WEB3_CARDANO_V1);
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
    // Null pricing is legitimate for V2/pointer entries — no warning.
  });

  it("stores fixed-pricing entries with non-numeric amounts as UNKNOWN pricing", async () => {
    const warnings = expectCoreLog(
      "warn",
      "A registry entry has an invalid fixed price",
    );
    const entries = [
      createRegistryEntry("entry-bad-amount", {
        AgentPricing: {
          pricingType: "Fixed",
          FixedPricing: {
            Amounts: [{ amount: "abc", unit: "TOKEN" }],
          },
        },
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.pricing.create.pricingType).toBe(
      PricingType.UNKNOWN,
    );
    expect(createCall.data.pricing.create.fixedPricing).toBeUndefined();
    expect(warnings[0]?.event).toMatchObject({
      agent: { identifier: "identifier-entry-bad-amount" },
    });
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
  });

  it("records an audit entry when a registry sync reprices a live agent", async () => {
    // The registry owns the price, so a seller edit becoming authoritative is
    // intended — but it must not be invisible. Already-charged work is
    // unaffected: credits come from the price read at hire time, refunds
    // reverse the stored transaction, and job sync reconciles against the
    // job's own purchaseAmounts snapshot. This log covers FUTURE hires.
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      pricingType: PricingType.FIXED,
      agentFixedPricingId: "fixed-pricing-old",
      fixedPricing: { amounts: [{ unit: "", amount: BigInt(10) }] },
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-repriced", {
          AgentPricing: {
            pricingType: "Fixed",
            FixedPricing: { Amounts: [{ amount: "100", unit: "" }] },
          },
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(captureMessageMock).toHaveBeenCalledWith(
      "Registry pricing changed for a live agent",
      expect.objectContaining({
        extra: expect.objectContaining({
          previousPricing: "FIXED:10lovelace",
          nextPricing: "FIXED:100lovelace",
        }),
      }),
    );
  });

  it("does not treat the legacy ADA spelling as a reprice", async () => {
    // V1 registry pricing is immutable, so a V1 agent can never genuinely
    // reprice. Rows ingested before this release stored ADA as "" while this
    // release projects "lovelace" — the same money. Comparing raw would
    // delete/recreate pricing for every such agent and report a reprice that
    // did not happen.
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      pricingType: PricingType.FIXED,
      agentFixedPricingId: "fixed-pricing-old",
      fixedPricing: { amounts: [{ unit: "", amount: BigInt(10) }] },
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-legacy-ada", {
          AgentPricing: {
            pricingType: "Fixed",
            FixedPricing: { Amounts: [{ amount: "10", unit: "lovelace" }] },
          },
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(captureMessageMock).not.toHaveBeenCalledWith(
      "Registry pricing changed for a live agent",
      expect.anything(),
    );
    // No delete/recreate churn either: the pricing rows are left alone.
    expect(unitValueDeleteManyMock).not.toHaveBeenCalled();
  });

  it("does not record an audit entry when the registry price is unchanged", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      pricingType: PricingType.FIXED,
      agentFixedPricingId: "fixed-pricing-old",
      fixedPricing: { amounts: [{ unit: "lovelace", amount: BigInt(10) }] },
    });
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-same-price", {
          AgentPricing: {
            pricingType: "Fixed",
            FixedPricing: { Amounts: [{ amount: "10", unit: "lovelace" }] },
          },
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(captureMessageMock).not.toHaveBeenCalledWith(
      "Registry pricing changed for a live agent",
      expect.anything(),
    );
  });

  it("replaces pricing and payment sources in a transaction when the agent already exists", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      agentFixedPricingId: "fixed-pricing-old",
    });
    const entries = [
      createRegistryEntry("entry-existing", {
        name: "Renamed Agent",
        type: "OpenApi",
        openApiSpecUrl: "https://example.com/spec.yaml",
        AgentPricing: {
          pricingType: "Fixed",
          FixedPricing: {
            Amounts: [{ amount: "42", unit: "TOKEN" }],
          },
        },
        SupportedPaymentSources: [
          {
            sourceIndex: 0,
            chain: "Cardano",
            network: "Mainnet",
            paymentSourceType: "Web3CardanoV1",
            address: "addr_test1_v1_contract",
            payTo: null,
            scheme: null,
            resource: null,
            pricing: { pricingType: "Free" },
          },
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(transactionMock).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      { timeout: 20_000 },
    );

    // Pricing is replaced in place: old fixed pricing rows are removed and the
    // new fixed pricing is attached to the same AgentPricing row.
    expect(agentPricingFindUniqueMock).toHaveBeenCalledWith({
      where: { id: "pricing-1" },
      select: {
        pricingType: true,
        agentFixedPricingId: true,
        fixedPricing: {
          select: { amounts: { select: { unit: true, amount: true } } },
        },
      },
    });
    expect(agentPricingUpdateMock).toHaveBeenNthCalledWith(1, {
      where: { id: "pricing-1" },
      data: {
        pricingType: PricingType.FIXED,
        fixedPricing: { disconnect: true },
      },
    });
    expect(unitValueDeleteManyMock).toHaveBeenCalledWith({
      where: { agentFixedPricingId: "fixed-pricing-old" },
    });
    expect(agentFixedPricingDeleteMock).toHaveBeenCalledWith({
      where: { id: "fixed-pricing-old" },
    });
    expect(agentPricingUpdateMock).toHaveBeenNthCalledWith(2, {
      where: { id: "pricing-1" },
      data: {
        fixedPricing: {
          create: {
            amounts: {
              createMany: {
                data: [{ amount: BigInt(42), unit: "token" }],
              },
            },
          },
        },
      },
    });

    // Payment sources are fully replaced.
    expect(agentPaymentSourceDeleteManyMock).toHaveBeenCalledWith({
      where: { agentId: "agent-db-1" },
    });

    // Registry-derived fields are refreshed on the existing row.
    expect(agentUpdateMock).toHaveBeenCalledTimes(1);
    const updateCall = agentUpdateMock.mock.calls[0]?.[0];
    expect(updateCall.where).toEqual({ id: "agent-db-1" });
    expect(updateCall.data.name).toBe("Renamed Agent");
    expect(updateCall.data.type).toBe(AgentEntryType.OPEN_API);
    expect(updateCall.data.openApiSpecUrl).toBe(
      "https://example.com/spec.yaml",
    );
    expect(updateCall.data.paymentType).toBe(PaymentType.WEB3_CARDANO_V1);
    expect(updateCall.data.status).toBe(AgentStatus.ONLINE);
    expect(updateCall.data.paymentSources).toEqual({
      create: [
        {
          sourceIndex: 0,
          chain: "Cardano",
          network: "Mainnet",
          paymentSourceType: "Web3CardanoV1",
          address: "addr_test1_v1_contract",
          payTo: null,
          scheme: null,
          resource: null,
          pricingType: PricingType.FREE,
        },
      ],
    });
    expect(advanceCursorMock).toHaveBeenCalledTimes(1);
  });

  it("does not recreate fixed pricing rows when the existing pricing was not fixed", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      agentFixedPricingId: null,
    });
    const entries = [
      createRegistryEntry("entry-existing-free", {
        AgentPricing: { pricingType: "Free" },
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentPricingUpdateMock).toHaveBeenCalledTimes(1);
    expect(agentPricingUpdateMock).toHaveBeenCalledWith({
      where: { id: "pricing-1" },
      data: { pricingType: PricingType.FREE },
    });
    expect(unitValueDeleteManyMock).not.toHaveBeenCalled();
    expect(agentFixedPricingDeleteMock).not.toHaveBeenCalled();
    expect(agentUpdateMock).toHaveBeenCalledTimes(1);
  });

  it("skips the pricing replacement entirely when the pricing is unchanged", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      pricingType: PricingType.FREE,
      agentFixedPricingId: null,
      fixedPricing: null,
    });
    const entries = [
      createRegistryEntry("entry-unchanged", {
        AgentPricing: { pricingType: "Free" },
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentPricingUpdateMock).not.toHaveBeenCalled();
    expect(unitValueDeleteManyMock).not.toHaveBeenCalled();
    expect(agentFixedPricingDeleteMock).not.toHaveBeenCalled();
    // The rest of the refresh still runs.
    expect(agentUpdateMock).toHaveBeenCalledTimes(1);
  });

  it("removes old fixed pricing rows without recreating them on a FIXED to FREE transition", async () => {
    agentFindUniqueMock.mockResolvedValue({
      id: "agent-db-1",
      pricingId: "pricing-1",
      registryVersion: 0,
    });
    agentPricingFindUniqueMock.mockResolvedValue({
      agentFixedPricingId: "fixed-pricing-old",
    });
    const entries = [
      createRegistryEntry("entry-now-free", {
        AgentPricing: { pricingType: "Free" },
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentPricingUpdateMock).toHaveBeenCalledTimes(1);
    expect(agentPricingUpdateMock).toHaveBeenCalledWith({
      where: { id: "pricing-1" },
      data: {
        pricingType: PricingType.FREE,
        fixedPricing: { disconnect: true },
      },
    });
    expect(unitValueDeleteManyMock).toHaveBeenCalledWith({
      where: { agentFixedPricingId: "fixed-pricing-old" },
    });
    expect(agentFixedPricingDeleteMock).toHaveBeenCalledWith({
      where: { id: "fixed-pricing-old" },
    });
  });

  it("normalizes the registry's empty-string ADA unit in projected V2 pricing", async () => {
    const entries = [
      createRegistryEntry("entry-v2-ada", {
        agentIdentifier: createV2AgentIdentifier(1),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [
          createCardanoV2PaymentSource({
            pricing: {
              pricingType: "Fixed",
              fixed: [{ asset: "", amount: "2000000" }],
            },
          }),
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.pricing.create.pricingType).toBe(PricingType.FIXED);
    expect(
      createCall.data.pricing.create.fixedPricing.create.amounts.createMany
        .data,
    ).toEqual([{ unit: "lovelace", amount: BigInt(2000000) }]);
    expect(
      createCall.data.paymentSources.create[0].amounts.createMany.data,
    ).toEqual([{ unit: "lovelace", amount: BigInt(2000000), decimals: null }]);
  });

  it("keeps only the first payment source when the registry serves duplicate source indexes", async () => {
    const entries = [
      createRegistryEntry("entry-dup-source", {
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        agentIdentifier: createV2AgentIdentifier(1),
        SupportedPaymentSources: [
          createCardanoV2PaymentSource(),
          createCardanoV2PaymentSource({
            address: "addr_test1_other_contract",
          }),
        ],
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.paymentSources.create).toHaveLength(1);
    expect(createCall.data.paymentSources.create[0].address).toBe(
      "addr_test1_contract",
    );
  });

  it("quarantines storage-unsafe entries and advances past them", async () => {
    expectCoreLog(
      "error",
      "Quarantined a registry entry that cannot be stored",
      3,
    );
    const entries = [
      createRegistryEntry("entry-v2-overflow-amount", {
        agentIdentifier: createV2AgentIdentifier(1),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [
          createCardanoV2PaymentSource({
            pricing: {
              pricingType: "Fixed",
              fixed: [
                {
                  asset: "lovelace",
                  amount: "9223372036854775808",
                  decimals: 6,
                },
              ],
            },
          }),
        ],
      }),
      createRegistryEntry("entry-v2-overflow-index", {
        agentIdentifier: createV2AgentIdentifier(2),
        paymentType: "Web3CardanoV2",
        AgentPricing: null,
        SupportedPaymentSources: [
          createCardanoV2PaymentSource({ sourceIndex: 25 }),
        ],
      }),
      createRegistryEntry("entry-v1-overflow-metadata", {
        metadataVersion: 2_147_483_648,
      }),
      createRegistryEntry("entry-valid", {
        statusUpdatedAt: "2026-02-24T16:00:00.000Z",
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));

    queryRawMock.mockResolvedValue([{ id: "agent-quarantine-match" }]);
    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentUpdateManyMock).toHaveBeenCalledTimes(3);
    expect(agentUpdateManyMock).toHaveBeenNthCalledWith(1, {
      where: {
        OR: [
          {
            registryIdentity: V2_AGENT_ROOT,
            registryVersion: { lte: 1 },
          },
          { id: { in: ["agent-quarantine-match"] } },
        ],
      },
      data: { status: AgentStatus.INVALID },
    });
    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    expect(agentCreateMock.mock.calls[0]?.[0].data.blockchainIdentifier).toBe(
      "identifier-entry-valid",
    );
    expect(captureMessageMock).toHaveBeenCalledTimes(3);
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-valid",
      lastSyncedAt: new Date("2026-02-24T16:00:00.000Z"),
    });
  });

  it("validates malformed entries before the rollback fence", async () => {
    const unquarantined = expectCoreLog(
      "error",
      "Could not quarantine a registry entry that cannot be stored, because it has no agent identifier",
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-missing-identifier", {
          agentIdentifier: undefined,
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).not.toHaveBeenCalled();
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Registry entry rejected before database persistence",
      expect.anything(),
    );
    expect(unquarantined[0]?.why).toBe(
      "The registry entry has a value Core cannot store",
    );
    expect(unquarantined[0]?.event.registryIssue).toEqual(expect.any(String));
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-missing-identifier",
      lastSyncedAt: new Date("2026-02-24T12:00:00.000Z"),
    });
  });

  it("parks at invalid cursor data after advancing a valid prefix", async () => {
    expectCoreLog(
      "error",
      "A registry entry has invalid cursor fields, so the batch stopped",
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-valid-prefix", {
          statusUpdatedAt: "2026-02-24T16:00:00.000Z",
        }),
        createRegistryEntry("entry-invalid-cursor", {
          statusUpdatedAt: "not-a-date",
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Registry entry has invalid cursor fields",
      expect.anything(),
    );
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-valid-prefix",
      lastSyncedAt: new Date("2026-02-24T16:00:00.000Z"),
    });
  });

  it("ingests entries from a registry that predates the V2 surface", async () => {
    const legacyEntry = createRegistryEntry("entry-pre-v2");
    for (const field of [
      "type",
      "openApiSpecUrl",
      "x402ResourcesUrl",
      "supersededByAgentIdentifier",
      "SupportedPaymentSources",
    ]) {
      delete legacyEntry[field];
    }
    getAgentsDiffMock.mockResolvedValue(ok([legacyEntry]));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    // Missing V2 fields degrade to the V1 projection; quarantining here would
    // mark an entire pre-V2 catalog INVALID.
    expect(agentUpdateManyMock).not.toHaveBeenCalled();
    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    expect(agentCreateMock.mock.calls[0]?.[0].data.type).toBe(
      AgentEntryType.STANDARD,
    );
  });

  it("quarantines null nested payment-source shapes without parking the cursor", async () => {
    const quarantines = expectCoreLog(
      "error",
      "Quarantined a registry entry that cannot be stored",
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-null-source", {
          SupportedPaymentSources: [null],
        }),
        createRegistryEntry("entry-after-null-source", {
          statusUpdatedAt: "2026-02-24T17:00:00.000Z",
        }),
      ]),
    );

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-after-null-source",
      lastSyncedAt: new Date("2026-02-24T17:00:00.000Z"),
    });
    expect(quarantines[0]?.event).toMatchObject({
      operation: "agent_registry_sync",
      agent: { identifier: "identifier-entry-null-source" },
      // Where the entry is invalid is a field; the why is Core's own sentence.
      registryIssue: expect.stringContaining("SupportedPaymentSources"),
    });
    expect(quarantines[0]?.why).toBe(
      "The registry entry has a value Core cannot store",
    );
    expect(quarantines[0]?.fix).toContain("registry owner");
  });

  it("does not hide a newer canonical revision for malformed older data", async () => {
    expectCoreLog(
      "error",
      "Quarantined a registry entry that cannot be stored",
    );
    getAgentsDiffMock.mockResolvedValue(
      ok([
        createRegistryEntry("entry-v2-old-malformed", {
          agentIdentifier: createV2AgentIdentifier(1),
          paymentType: "Web3CardanoV2",
          AgentPricing: null,
          SupportedPaymentSources: [null],
        }),
      ]),
    );

    queryRawMock.mockResolvedValue([{ id: "agent-quarantine-match" }]);
    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentUpdateManyMock).toHaveBeenCalledWith({
      where: {
        OR: [
          {
            registryIdentity: V2_AGENT_ROOT,
            registryVersion: { lte: 1 },
          },
          { id: { in: ["agent-quarantine-match"] } },
        ],
      },
      data: { status: AgentStatus.INVALID },
    });
  });

  it("stops the batch without advancing the cursor when the first create fails", async () => {
    expectCoreLog(
      "warn",
      "The agents sync processed no registry entry, so its cursor did not move",
    );
    const upsertErrors = expectCoreLog(
      "error",
      "Could not save an agent from the registry, so the batch stopped",
    );
    const entries = [
      createRegistryEntry("entry-1"),
      createRegistryEntry("entry-2"),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentCreateMock.mockRejectedValueOnce(new Error("db down"));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(1);
    const createCall = agentCreateMock.mock.calls[0]?.[0];
    expect(createCall.data.blockchainIdentifier).toBe("identifier-entry-1");
    expect(advanceCursorMock).not.toHaveBeenCalled();
    // The failure that ends the run sits on the run's own event.
    expect(upsertErrors[0]?.event).toMatchObject({
      operation: "agent_registry_sync",
      agent: { identifier: "identifier-entry-1" },
      agentRegistrySync: { processed: 0 },
    });
    expect(upsertErrors[0]?.fix).toContain("next agents sync retries");
  });

  it("advances the cursor only past the last successful entry when a later create fails", async () => {
    const upsertErrors = expectCoreLog(
      "error",
      "Could not save an agent from the registry, so the batch stopped",
    );
    const entries = [
      createRegistryEntry("entry-1", {
        statusUpdatedAt: "2026-02-24T15:00:00.000Z",
      }),
      createRegistryEntry("entry-2", {
        statusUpdatedAt: "2026-02-24T16:00:00.000Z",
      }),
    ];
    getAgentsDiffMock.mockResolvedValue(ok(entries));
    agentCreateMock
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("db down"));

    const agentSyncService = await getAgentSyncService();
    await agentSyncService.syncRegistryAgents(
      AGENTS_SYNC_METADATA_KEY,
      createSyncExecutionOptions(),
    );

    expect(agentCreateMock).toHaveBeenCalledTimes(2);
    expect(advanceCursorMock).toHaveBeenCalledWith(AGENTS_SYNC_METADATA_KEY, {
      cursorId: "entry-1",
      lastSyncedAt: new Date("2026-02-24T15:00:00.000Z"),
    });
    expect(upsertErrors[0]?.event).toMatchObject({
      agent: { identifier: "identifier-entry-2" },
      agentRegistrySync: { processed: 1 },
    });
  });
});

describe("agentSyncService.syncAgentSummaries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    agentUpdateMock.mockResolvedValue(undefined);
  });

  it("loads online visible agents without summary and stores generated summaries", async () => {
    const agentSyncService = await getAgentSyncService();
    const options = createSyncExecutionOptions();
    agentFindManyMock.mockResolvedValue([
      {
        id: "agent-1",
        description: "Base description",
        metadataOverride: null,
      },
      {
        id: "agent-2",
        description: "Old description",
        metadataOverride: { description: "Override description" },
      },
      {
        id: "agent-3",
        description: null,
        metadataOverride: null,
      },
    ]);
    openrouterGenerateAgentSummaryMock
      .mockResolvedValueOnce({ kind: "summary", text: "Summary one" })
      .mockResolvedValueOnce(null);

    await agentSyncService.syncAgentSummaries(options);

    expect(agentFindManyMock).toHaveBeenCalledWith({
      where: {
        status: AgentStatus.ONLINE,
        isShown: true,
        summary: null,
        summaryDeclinedAt: null,
        OR: [
          { description: { not: null } },
          { metadataOverride: { description: { not: null } } },
        ],
      },
      include: {
        metadataOverride: true,
      },
      take: 20,
    });

    expect(openrouterGenerateAgentSummaryMock).toHaveBeenNthCalledWith(
      1,
      "Base description",
      {
        abortSignal: options.abortSignal,
      },
    );
    expect(openrouterGenerateAgentSummaryMock).toHaveBeenNthCalledWith(
      2,
      "Override description",
      {
        abortSignal: options.abortSignal,
      },
    );
    expect(agentUpdateMock).toHaveBeenCalledTimes(1);
    expect(agentUpdateMock).toHaveBeenCalledWith({
      where: {
        id: "agent-1",
      },
      data: {
        summary: "Summary one",
      },
    });
  });

  it("records a declined summary so the agent leaves the candidate set", async () => {
    const agentSyncService = await getAgentSyncService();
    const updatedAt = new Date("2026-09-01T00:00:00.000Z");
    agentFindManyMock.mockResolvedValue([
      {
        id: "agent-1",
        description: "test",
        metadataOverride: null,
        updatedAt,
      },
    ]);
    openrouterGenerateAgentSummaryMock.mockResolvedValue({ kind: "declined" });

    await agentSyncService.syncAgentSummaries({
      abortSignal: new AbortController().signal,
      shouldContinue: () => true,
    });

    expect(agentUpdateMock).toHaveBeenCalledWith({
      where: { id: "agent-1" },
      data: { summaryDeclinedAt: expect.any(Date), updatedAt },
    });
  });

  it("passes abort signal to summary generation", async () => {
    const agentSyncService = await getAgentSyncService();
    const abortController = new AbortController();
    agentFindManyMock.mockResolvedValue([
      {
        id: "agent-1",
        description: "Base description",
        metadataOverride: null,
      },
    ]);
    openrouterGenerateAgentSummaryMock.mockResolvedValue(null);

    await agentSyncService.syncAgentSummaries({
      abortSignal: abortController.signal,
      shouldContinue: () => true,
    });

    expect(openrouterGenerateAgentSummaryMock).toHaveBeenCalledWith(
      "Base description",
      {
        abortSignal: abortController.signal,
      },
    );
  });

  it("skips summary write when cancellation is requested before persistence", async () => {
    const agentSyncService = await getAgentSyncService();
    agentFindManyMock.mockResolvedValue([
      {
        id: "agent-1",
        description: "Base description",
        metadataOverride: null,
      },
    ]);
    openrouterGenerateAgentSummaryMock.mockResolvedValue({
      kind: "summary",
      text: "Summary one",
    });

    let continueChecks = 0;
    const shouldContinue = vi.fn(() => {
      continueChecks += 1;
      return continueChecks < 3;
    });

    await agentSyncService.syncAgentSummaries({
      abortSignal: new AbortController().signal,
      shouldContinue,
    });

    expect(openrouterGenerateAgentSummaryMock).toHaveBeenCalledTimes(1);
    expect(agentUpdateMock).not.toHaveBeenCalled();
  });

  it("stops summary sync immediately when shouldContinue returns false", async () => {
    const agentSyncService = await getAgentSyncService();
    const shouldContinue = vi.fn().mockReturnValue(false);

    await agentSyncService.syncAgentSummaries({
      abortSignal: new AbortController().signal,
      shouldContinue,
    });

    expect(agentFindManyMock).not.toHaveBeenCalled();
    expect(openrouterGenerateAgentSummaryMock).not.toHaveBeenCalled();
    expect(agentUpdateMock).not.toHaveBeenCalled();
  });

  it("continues summary processing when one generation fails", async () => {
    const agentSyncService = await getAgentSyncService();
    const options = createSyncExecutionOptions();
    const summaryErrors = expectCoreLog(
      "error",
      "Could not generate a summary for an agent",
    );

    agentFindManyMock.mockResolvedValue([
      {
        id: "agent-1",
        description: "Description one",
        metadataOverride: null,
      },
      {
        id: "agent-2",
        description: "Description two",
        metadataOverride: null,
      },
    ]);
    openrouterGenerateAgentSummaryMock
      .mockRejectedValueOnce(new Error("OpenRouter down"))
      .mockResolvedValueOnce({ kind: "summary", text: "Summary two" });

    await agentSyncService.syncAgentSummaries(options);

    expect(agentUpdateMock).toHaveBeenCalledTimes(1);
    expect(agentUpdateMock).toHaveBeenCalledWith({
      where: { id: "agent-2" },
      data: { summary: "Summary two" },
    });
    expect(summaryErrors[0]?.event).toMatchObject({
      operation: "agent_summary_sync",
      agent: { id: "agent-1" },
    });
    const summaries = coreLogEvents().filter(
      (event) => event.agentSummarySync !== undefined,
    );
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      level: "info",
      agentSummarySync: { failed: 1, stopped: null },
    });
  });

  it("logs a summary failure without the agent's description or the generated summary", async () => {
    const errors = expectCoreLog(
      "error",
      "Could not generate a summary for an agent",
    );
    const agentSyncService = await getAgentSyncService();
    agentFindManyMock.mockResolvedValue([
      {
        id: "agent-1",
        description: "Private seller pitch",
        metadataOverride: null,
      },
    ]);
    openrouterGenerateAgentSummaryMock.mockResolvedValue({
      kind: "summary",
      text: "Generated summary text",
    });
    // The update's error quotes what it tried to write, like Prisma does.
    agentUpdateMock.mockRejectedValueOnce(
      Object.assign(
        new Error(
          "Invalid update: summary 'Generated summary text' for 'Private seller pitch'",
        ),
        { code: "P2000" },
      ),
    );

    await agentSyncService.syncAgentSummaries(createSyncExecutionOptions());

    expect(errors[0]).toMatchObject({
      why: "Generating or saving the summary failed",
      cause: undefined,
    });
    expect(errors[0]?.event).toMatchObject({
      agent: { id: "agent-1" },
      failure: { errorName: "Error", code: "P2000" },
    });
    const drained = JSON.stringify(errors[0]?.event);
    expect(drained).not.toContain("Private seller pitch");
    expect(drained).not.toContain("Generated summary text");
  });

  it("times the summary run from its start", async () => {
    const agentSyncService = await getAgentSyncService();
    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    agentFindManyMock.mockResolvedValue([
      { id: "agent-1", description: "Description one", metadataOverride: null },
    ]);
    openrouterGenerateAgentSummaryMock.mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 2_500);
      return { kind: "summary", text: "Summary one" };
    });

    await agentSyncService.syncAgentSummaries(createSyncExecutionOptions());

    const summary = coreLogEvents().find(
      (event) => event.agentSummarySync !== undefined,
    );
    expect(summary?.duration).toBe("2.50s");
  });
});

let scope: ReturnType<typeof testNetworkScope>;
const node = {
  network: "mainnet" as const,
  getCardanoV2RailReadiness: getCardanoV2RailReadinessMock,
};

describe("agentSyncService.syncCardanoV2RailReadiness", () => {
  const readySources = [
    {
      policyId: "ab".repeat(28),
      smartContractAddress: "addr_test1_v2_contract",
    },
  ];
  // The retry backoff is real seconds. Every test here drives the failure
  // path, so without this the suite spends 3.25s per failing cycle and a
  // timed-out test leaks its unfinished attempts into the next one.
  const noSleep = async () => undefined;

  beforeEach(() => {
    scope = testNetworkScope();
    vi.clearAllMocks();
    syncMetadataCreateManyMock.mockResolvedValue({ count: 1 });
    syncMetadataDeleteManyMock.mockResolvedValue({ count: 0 });
    syncMetadataFindUniqueMock.mockResolvedValue(null);
    syncMetadataUpdateManyMock.mockResolvedValue({ count: 0 });
    syncMetadataUpsertMock.mockResolvedValue(undefined);
  });

  it("caches exact purchase-ready sources under the readiness key", async () => {
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(true);

    expect(syncMetadataUpsertMock).toHaveBeenCalledTimes(1);
    expect(syncMetadataUpsertMock).toHaveBeenCalledWith({
      where: { key: "cardano-v2-rail-readiness" },
      create: {
        key: "cardano-v2-rail-readiness",
        cursorId: JSON.stringify(readySources),
        lastSyncedAt: expect.any(Date),
      },
      update: {
        cursorId: JSON.stringify(readySources),
        lastSyncedAt: expect.any(Date),
      },
    });
    expect(syncMetadataDeleteManyMock).toHaveBeenCalledWith({
      where: { key: "cardano-v2-rail-readiness-failure" },
    });
  });

  it("reports no change when a FRESH cache holds the same source set", async () => {
    const agentSyncService = await getAgentSyncService();
    syncMetadataFindUniqueMock.mockResolvedValue({
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date(),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(false);
  });

  it("reports no change when a long-unrefreshed row returns the same source set", async () => {
    // Age is not a change. Readers always serve the last recorded value, so
    // no window exists in which they saw [] and priced from the fallback —
    // there is nothing to reproject, and replaying ~2.4k entries because a
    // cron was late would delay every genuine registry update behind it.
    const agentSyncService = await getAgentSyncService();
    syncMetadataFindUniqueMock.mockResolvedValue({
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(false);
  });

  it("caches an empty list when no source is purchase-ready", async () => {
    const emptyWarnings = expectCoreLog(
      "warn",
      "No Cardano V2 payment source is purchase-ready",
      2,
    );
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(ok([]));

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    expect(syncMetadataUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { key: "cardano-v2-rail-readiness" },
        update: expect.objectContaining({ cursorId: "[]" }),
      }),
    );
    // This page is load-bearing for the failure path's latch: a recorded "[]"
    // is left latched there precisely BECAUSE going empty already paged here.
    // Delete this and the two together go silent for a whole outage.
    expect(captureMessageMock).toHaveBeenCalledWith(
      "Cardano V2 rail reports no purchase-ready source; all V2 agents are hidden",
      "error",
    );

    // On the transition only. A catalogue that was already empty must not
    // page again every five minutes for as long as it stays empty.
    captureMessageMock.mockClear();
    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: "[]",
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    await agentSyncService.syncCardanoV2RailReadiness(scope, node);
    expect(captureMessageMock).not.toHaveBeenCalled();
    expect(emptyWarnings[0]?.event).toMatchObject({
      level: "warn",
      operation: "agent_cardano_v2_readiness",
      cardanoV2Readiness: { changed: true },
    });
  });

  it("keeps the last cached value when the readiness check fails", async () => {
    expectReadinessAttempts(3, "payment node unavailable");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    expect(syncMetadataUpsertMock).not.toHaveBeenCalled();
    expect(syncMetadataCreateManyMock).toHaveBeenCalledWith({
      data: [
        {
          key: "cardano-v2-rail-readiness-failure",
          cursorId: "failed",
          lastSyncedAt: expect.any(Date),
        },
      ],
      skipDuplicates: true,
    });
  });

  it("does not crash registry sync when the failure marker cannot be stored", async () => {
    expectReadinessAttempts(3, "payment node unavailable");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const warnings = expectCoreLog(
      "warn",
      "Could not record the Cardano V2 readiness failure",
    );
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    syncMetadataCreateManyMock.mockRejectedValue(new Error("database down"));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(false);

    expect(captureExceptionMock).not.toHaveBeenCalled();
    expect(causeMessage(warnings[0]?.cause)).toBe("database down");
    // Every warning of the check sits on its one event.
    expect(warnings[0]?.event).toMatchObject({
      operation: "agent_cardano_v2_readiness",
      cardanoV2Readiness: { changed: false },
    });
  });

  it("does not crash registry sync when the readiness cache cannot be read", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not save the Cardano V2 rail readiness",
    );
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));
    syncMetadataFindUniqueMock.mockRejectedValue(new Error("database down"));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(false);

    expect(syncMetadataUpsertMock).not.toHaveBeenCalled();
    expect(causeMessage(warnings[0]?.cause)).toBe("database down");
  });

  it("does not crash registry sync when the readiness cache cannot be written", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not save the Cardano V2 rail readiness",
    );
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));
    syncMetadataUpsertMock.mockRejectedValue(new Error("database down"));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(false);

    expect(syncMetadataDeleteManyMock).not.toHaveBeenCalled();
    expect(causeMessage(warnings[0]?.cause)).toBe("database down");
  });

  it("keeps a readiness change when failure-marker cleanup fails", async () => {
    const warnings = expectCoreLog(
      "warn",
      "Could not clear the Cardano V2 readiness failure marker",
    );
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));
    syncMetadataDeleteManyMock.mockRejectedValue(new Error("database down"));

    await expect(
      agentSyncService.syncCardanoV2RailReadiness(scope, node, {
        sleep: noSleep,
      }),
    ).resolves.toBe(true);

    expect(syncMetadataUpsertMock).toHaveBeenCalledTimes(1);
    expect(causeMessage(warnings[0]?.cause)).toBe("database down");
  });

  it("forwards the caller's abort into the readiness attempt", async () => {
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));
    const controller = new AbortController();

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      signal: controller.signal,
      sleep: noSleep,
    });

    // Each attempt carries its OWN deadline, so the signal the client sees is
    // not the caller's object. What must still hold is that the caller can
    // stop an attempt in flight.
    const attemptSignal = getCardanoV2RailReadinessMock.mock.calls[0]?.[0]
      ?.signal as AbortSignal | undefined;
    expect(attemptSignal).toBeInstanceOf(AbortSignal);
    expect(attemptSignal?.aborted).toBe(false);
    controller.abort();
    expect(attemptSignal?.aborted).toBe(true);
  });

  it("retries a fast failure and keeps the recovered result", async () => {
    const warnings = expectReadinessAttempts(
      2,
      "rail-readiness unknown: ECONNREFUSED",
    );
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock
      .mockResolvedValueOnce(err("rail-readiness unknown: ECONNREFUSED"))
      .mockResolvedValueOnce(err("rail-readiness unknown: ECONNREFUSED"))
      .mockResolvedValueOnce(ok(readySources));

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(3);
    // The log names the attempt that FAILED, not the one about to start.
    expect(warnings[0]?.why).toBe(
      "Attempt 1 got no answer from the payment node",
    );
    expect(causeMessage(warnings[0]?.cause)).toBe(
      "rail-readiness unknown: ECONNREFUSED",
    );
    // A cycle that recovered is not a failed cycle: it caches, and it must
    // neither write the failure marker nor alert.
    expect(syncMetadataUpsertMock).toHaveBeenCalledTimes(1);
    expect(syncMetadataCreateManyMock).not.toHaveBeenCalled();
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("gives up after four attempts and reports the streak once", async () => {
    expectReadinessAttempts(3, "rail-readiness unknown: ECONNREFUSED");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("rail-readiness unknown: ECONNREFUSED"),
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(4);
    // Retries are not extra alerts. The whole cycle is still one failure.
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
  });

  it("stops retrying the moment the caller aborts", async () => {
    expectReadinessAttempts(3, "rail-readiness unknown: ECONNREFUSED");
    const checkFailures = expectReadinessCheckFailures([
      "rail-readiness unknown: ECONNREFUSED",
      "rail-readiness unknown: AbortError",
    ]);
    const agentSyncService = await getAgentSyncService();

    // Establish the contrast first, or this test cannot fail: the same
    // failure without an abort spends the full four attempts.
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("rail-readiness unknown: ECONNREFUSED"),
    );
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(4);

    // With an abort raised during the first attempt, the loop stops there.
    // The cron budget is shared with the registry sync, and spending it on
    // retries past the deadline is what the guard exists to stop.
    getCardanoV2RailReadinessMock.mockReset();
    const controller = new AbortController();
    getCardanoV2RailReadinessMock.mockImplementation(async () => {
      controller.abort();
      return err("rail-readiness unknown: AbortError");
    });

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      signal: controller.signal,
      sleep: noSleep,
    });

    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(1);
    expect(checkFailures.map((entry) => causeMessage(entry.cause))).toEqual([
      "rail-readiness unknown: ECONNREFUSED",
      "rail-readiness unknown: AbortError",
    ]);
  });

  it("waits between retries so a blip has time to clear", async () => {
    expectReadinessAttempts(3, "rail-readiness unknown: ECONNREFUSED");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    const waits: number[] = [];
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("rail-readiness unknown: ECONNREFUSED"),
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    // Without a wait, four attempts against a node that fails in
    // milliseconds all land inside the same millisecond and survive no blip
    // at all. The wait is the whole point of the retry.
    expect(waits).toEqual([250, 1_000, 2_000]);
  });

  it("gives every attempt its own deadline", async () => {
    expectReadinessAttempts(3, "rail-readiness unknown: ECONNREFUSED");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    const seen: (AbortSignal | undefined)[] = [];
    getCardanoV2RailReadinessMock.mockImplementation(
      async ({ signal }: { signal?: AbortSignal }) => {
        seen.push(signal);
        return err("rail-readiness unknown: ECONNREFUSED");
      },
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    // Reusing one signal across attempts would hand attempt two a timeout
    // that already fired, so every retry would return instantly without
    // reaching the node. Distinct signals, none of them already spent, is
    // what proves each attempt got its own clock.
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
    for (const signal of seen) {
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
    }
  });

  it("ships the budget this rail was tuned for", () => {
    // An operational decision, not an implementation detail. The test above
    // proves the wiring holds for ANY budget of this shape, so without this
    // the shipped numbers could drift by a factor of two unnoticed: 20s is
    // what a healthy payment node is given to answer, and the ceiling has to
    // outlast one attempt and fall short of two. Changing either is fine. It
    // should cost a deliberate edit here.
    expect(READINESS_BUDGET).toEqual({
      attemptTimeoutMs: 20_000,
      totalTimeoutMs: 25_000,
      backoffMs: [250, 1_000, 2_000],
    });
  });

  it("holds at the last backoff step when the budget runs short of retries", async () => {
    expectReadinessAttempts(3, "rail-readiness unknown: ECONNREFUSED");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    const waits: number[] = [];
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("rail-readiness unknown: ECONNREFUSED"),
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: async (ms) => {
        waits.push(ms);
      },
      budget: { attemptTimeoutMs: 50, totalTimeoutMs: 200, backoffMs: [1, 5] },
    });

    // A budget with fewer steps than retries holds at its LAST one. Two
    // distinct steps, because a single-element array cannot tell the last
    // step from the first. Without the hold the index runs off the end and
    // every later retry waits on `undefined`, which setTimeout reads as zero:
    // the retries survive no blip and nothing else would notice.
    expect(waits).toEqual([1, 5, 5]);
  });

  it("stops a hanging node at the ceiling, not at the attempt count", async () => {
    expectReadinessAttempts(1, "rail-readiness unknown: AbortError");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    // A node that never answers on its own. Only a deadline ends this.
    getCardanoV2RailReadinessMock.mockImplementation(
      ({ signal }: { signal: AbortSignal }) =>
        new Promise((resolve) => {
          signal.addEventListener(
            "abort",
            () => resolve(err("rail-readiness unknown: AbortError")),
            { once: true },
          );
        }),
    );

    const waits: number[] = [];
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: async (ms) => {
        waits.push(ms);
      },
      // The shipped budget's shape, scaled down. The real 20s and 25s are
      // unreachable from a test: AbortSignal.timeout does not go through
      // the global setTimeout, so no fake timer can wind one forward, and
      // a real one would cost 20s of suite time. 20ms/25ms is the same
      // shape but loses the second attempt when the suite is busy; 50/80
      // still fits one attempt plus backoff and not two.
      budget: {
        attemptTimeoutMs: 50,
        totalTimeoutMs: 80,
        backoffMs: [1, 1, 1],
      },
    });

    // Two attempts, not four. This is the only test that reads the deadlines
    // at all, so it is what stands between the wiring and three silent
    // regressions: dropping the total ceiling gives four attempts, ignoring
    // the per-attempt timeout hangs, and swapping the two numbers gives one.
    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(2);
    // One wait, between the two attempts. A loop that noticed the dead
    // deadline only AFTER sleeping would burn a second backoff on the way
    // out, which is up to 2s of the cron's budget spent on nothing.
    expect(waits).toEqual([1]);
  });

  it("does not spend an attempt on a deadline that died during the wait", async () => {
    expectReadinessAttempts(1, "rail-readiness unknown: ECONNREFUSED");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();
    const controller = new AbortController();
    getCardanoV2RailReadinessMock
      .mockResolvedValueOnce(err("rail-readiness unknown: ECONNREFUSED"))
      .mockResolvedValue(err("rail-readiness unknown: AbortError"));

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      signal: controller.signal,
      // The backoff is where a short budget usually runs out: the node has
      // already answered, so nothing else is watching the deadline.
      sleep: async () => {
        controller.abort();
      },
    });

    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(1);
    // A request issued on an already-dead signal would overwrite the result
    // and hand the operator "AbortError" instead of the reason the node
    // failed, which is the one detail that makes the page actionable.
    expect(captureExceptionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("ECONNREFUSED"),
      }),
      expect.anything(),
    );
  });

  it("backs off for real when the caller injects no sleep", async () => {
    expectReadinessAttempts(1, "rail-readiness unknown: ECONNREFUSED");
    const agentSyncService = await getAgentSyncService();
    getCardanoV2RailReadinessMock
      .mockResolvedValueOnce(err("rail-readiness unknown: ECONNREFUSED"))
      .mockResolvedValueOnce(ok(readySources));
    const firstBackoffMs = READINESS_BUDGET.backoffMs[0] ?? 0;

    const startedAt = Date.now();
    await agentSyncService.syncCardanoV2RailReadiness(scope, node);
    const elapsedMs = Date.now() - startedAt;

    // Every other test in this block injects a sleep, so this is the only one
    // that runs the shipped default. A no-op default would retry inside the
    // same millisecond and clear no blip at all, which is the whole reason
    // the backoff exists.
    expect(getCardanoV2RailReadinessMock).toHaveBeenCalledTimes(2);
    expect(elapsedMs).toBeGreaterThanOrEqual(firstBackoffMs - 5);
  });

  it("reports a readiness failure to Sentry once per failure streak", async () => {
    expectReadinessAttempts(6, "payment node unavailable");
    expectReadinessCheckFailures(Array(2).fill("payment node unavailable"));
    const agentSyncService = await getAgentSyncService();

    // Warm: readiness HAS been recorded, so readers keep serving the last
    // known value and a failed check costs nothing user-visible. One page.
    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Cardano V2 rail readiness check failed: payment node unavailable",
      }),
      expect.objectContaining({
        // Warm failures are a warning, not a page: the last recorded value is
        // still being served, so nothing user-visible has degraded.
        level: "warning",
        tags: { cardano_v2_readiness: "stale" },
      }),
    );

    // A different process loses the atomic insert race and also dedupes.
    syncMetadataCreateManyMock.mockResolvedValue({ count: 0 });
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
  });

  it("keeps paging while no readiness row has ever been written", async () => {
    expectReadinessAttempts(6, "payment node unavailable");
    expectReadinessCheckFailures(Array(2).fill("payment node unavailable"));
    const agentSyncService = await getAgentSyncService();

    // Cold start: no readiness row has ever been written, so
    // getCardanoV2ReadySources returns [] and the ENTIRE V2 catalogue is
    // hidden — every V2 agent unlistable, every V2 task payment 422. The
    // one-shot latch is right for the stale case but would spend its single
    // page minutes after deploy and then go quiet through the whole outage,
    // leaving silence indistinguishable from "no V2 agents configured".
    syncMetadataFindUniqueMock.mockResolvedValue(null);
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("the entire V2 catalogue is hidden"),
      }),
      expect.objectContaining({
        // A hidden catalogue IS the outage, so it keeps the error level.
        level: "error",
        tags: { cardano_v2_readiness: "hidden" },
      }),
    );

    // The latch is now held by the earlier insert, so any other failure would
    // go quiet here. A catalogue that has never been recorded must page
    // anyway: it produced no page of its own to fall back on, and silence is
    // indistinguishable from a healthy deployment with no V2 agents.
    syncMetadataCreateManyMock.mockResolvedValue({ count: 0 });
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(2);
    // Sustained error-level paging IS the bypass. A repeat that quietly
    // dropped to a warning would satisfy the count above and defeat it.
    expect(captureExceptionMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        level: "error",
        tags: { cardano_v2_readiness: "hidden" },
      }),
    );
  });

  it("escalates a stale streak to an error once it outlives the threshold", async () => {
    expectReadinessAttempts(3, "payment node unavailable");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();

    // Sources are recorded and still served, so every tick of this streak is
    // a "stale" warning and the latch silences all but the first. Nothing
    // expires the recorded value, so V2 agents stay listed and priced the
    // whole time while every purchase against them fails at the node. Half an
    // hour of that is an outage, not a blip.
    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    // The latch is held by an earlier tick, and the conditional update wins.
    syncMetadataCreateManyMock.mockResolvedValue({ count: 0 });
    syncMetadataUpdateManyMock.mockResolvedValue({ count: 1 });

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("has failed for over 30m"),
      }),
      expect.objectContaining({
        level: "error",
        tags: { cardano_v2_readiness: "stale_sustained" },
      }),
    );

    // Only a streak that has actually run long may escalate, and only from
    // the un-escalated state. Without both, the first tick of every streak
    // would escalate itself and the threshold would mean nothing.
    expect(syncMetadataUpdateManyMock).toHaveBeenCalledWith({
      where: {
        key: "cardano-v2-rail-readiness-failure",
        cursorId: "failed",
        lastSyncedAt: { lt: expect.any(Date) },
      },
      data: { cursorId: "escalated" },
    });
    const where = syncMetadataUpdateManyMock.mock.calls[0]?.[0]?.where as {
      lastSyncedAt: { lt: Date };
    };
    expect(Date.now() - where.lastSyncedAt.lt.getTime()).toBeGreaterThanOrEqual(
      30 * 60 * 1000,
    );
  });

  it("stays quiet while a stale streak is still short", async () => {
    expectReadinessAttempts(3, "payment node unavailable");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();

    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    // Latch held, and the marker is younger than the threshold, so the
    // conditional update matches nothing.
    syncMetadataCreateManyMock.mockResolvedValue({ count: 0 });
    syncMetadataUpdateManyMock.mockResolvedValue({ count: 0 });

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    // One timed-out attempt inside a five-minute cron must stay silent. That
    // silence is the whole point of this branch, and the escalation above
    // must not undo it.
    expect(captureExceptionMock).not.toHaveBeenCalled();
  });

  it("escalates once per streak, not once per tick", async () => {
    expectReadinessAttempts(9, "payment node unavailable");
    expectReadinessCheckFailures(Array(3).fill("payment node unavailable"));
    const agentSyncService = await getAgentSyncService();

    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    syncMetadataCreateManyMock.mockResolvedValue({ count: 0 });
    syncMetadataUpdateManyMock.mockResolvedValue({ count: 1 });

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);

    // The row now reads "escalated", so the same conditional update matches
    // nothing on every later tick. Without that state in the row this would
    // page every five minutes for the rest of the outage, which is exactly
    // the alarm flood the latch exists to prevent.
    syncMetadataUpdateManyMock.mockResolvedValue({ count: 0 });
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
  });

  it("does not try to escalate on the tick that starts the streak", async () => {
    expectReadinessAttempts(3, "payment node unavailable");
    expectCoreLog("warn", "The Cardano V2 rail readiness check failed");
    const agentSyncService = await getAgentSyncService();

    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: JSON.stringify(readySources),
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    // count > 0 means this worker just wrote the marker, so the streak is
    // seconds old. Reading it back to ask whether it is half an hour old is
    // a wasted round trip on a path that already alerts.
    syncMetadataCreateManyMock.mockResolvedValue({ count: 1 });

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });

    expect(syncMetadataUpdateManyMock).not.toHaveBeenCalled();
    expect(captureExceptionMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        level: "warning",
        tags: { cardano_v2_readiness: "stale" },
      }),
    );
  });

  it("treats a recorded empty source set as hidden, not stale", async () => {
    expectReadinessAttempts(6, "payment node unavailable");
    expectReadinessCheckFailures(Array(2).fill("payment node unavailable"));
    const agentSyncService = await getAgentSyncService();

    // A tick where the node reported nothing purchase-ready still upserts a
    // row, holding "[]". Row EXISTENCE therefore says "warm" while readers
    // see exactly the cold outage: getCardanoV2ReadySources returns [], no V2
    // agent is listable, every V2 payment 422s. Gating the SEVERITY on row
    // existence would call that "warm" and downgrade a live outage to a
    // warning.
    syncMetadataFindUniqueMock.mockResolvedValue({
      key: "cardano-v2-rail-readiness",
      cursorId: "[]",
      lastSyncedAt: new Date("2026-02-24T00:00:00.000Z"),
    });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );

    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
    expect(captureExceptionMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: expect.stringContaining("the entire V2 catalogue is hidden"),
      }),
      expect.objectContaining({
        level: "error",
        tags: { cardano_v2_readiness: "hidden" },
      }),
    );

    // The severity is where this case differs, and only the severity. The
    // latch still holds it to one page per streak, because the catalogue
    // going empty already paged on the success path that recorded it.
    // Bypassing the latch here too would page every five minutes for the
    // length of the outage, which is noise this change exists to cut.
    syncMetadataCreateManyMock.mockResolvedValue({ count: 0 });
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);
  });

  it("re-arms the Sentry report after a successful check", async () => {
    expectReadinessAttempts(6, "payment node unavailable");
    expectReadinessCheckFailures(Array(2).fill("payment node unavailable"));
    const agentSyncService = await getAgentSyncService();

    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(1);

    getCardanoV2RailReadinessMock.mockResolvedValue(ok(readySources));
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(syncMetadataDeleteManyMock).toHaveBeenCalledWith({
      where: { key: "cardano-v2-rail-readiness-failure" },
    });

    syncMetadataCreateManyMock.mockResolvedValue({ count: 1 });
    getCardanoV2RailReadinessMock.mockResolvedValue(
      err("payment node unavailable"),
    );
    await agentSyncService.syncCardanoV2RailReadiness(scope, node, {
      sleep: noSleep,
    });
    expect(captureExceptionMock).toHaveBeenCalledTimes(2);
  });
});
