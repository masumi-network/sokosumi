import {
  AgentEntryType,
  AgentStatus,
  PaymentType,
  PricingType,
  VendorTrustTier,
} from "@sokosumi/database";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { HTTPException } from "hono/http-exception";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getPaymentInformationMock } = vi.hoisted(() => ({
  getPaymentInformationMock: vi.fn(),
}));

vi.mock("@/clients/masumi", () => ({
  masumiClients: () => ({
    registry: {
      getPaymentInformation: getPaymentInformationMock,
    },
  }),
}));

import { MS_PER_DAY } from "@/helpers/coworker-credit-safety";
import type { NetworkScope } from "@/lib/db/network-scope";
import type { Network } from "@/lib/network";
import type { AuthenticationContext } from "@/middleware/auth";

import {
  type MasumiTaskPaymentCandidate,
  verifyMasumiTaskPaymentCatalog,
} from "./masumi-task-payment";

const NOW = new Date("2026-12-07T12:00:00.000Z");
const NOW_MS = BigInt(NOW.getTime());
const V1_POLICY = "1".repeat(56);
const V1_AGENT_ID_UPPER = `${V1_POLICY}ABCDEF0123`;
const V1_AGENT_ID_LOWER = V1_AGENT_ID_UPPER.toLowerCase();
const REGISTERED_SELLER_VKEY = "a".repeat(56);

const V2_POLICY = "7e8bdaf2b2b919a3a4b94002cafb50086c0c845fe535d07a77ab7f77";
const V2_AGENT_IDENTIFIER = `${V2_POLICY}0001020304050607`;
const V2_CONTRACT =
  "addr_test1wz7j4kmg2cs7yf92uat3ed4a3u97kr7axxr4avaz0lhwdsqukgwfm";

function buildScope(params: {
  network?: Network;
  agents: unknown[];
  readyV2Sources?: { policyId: string; smartContractAddress: string }[];
}): NetworkScope {
  const network = params.network ?? "preprod";
  return {
    network,
    sharedDb: {
      syncMetadata: {
        findUnique: vi
          .fn()
          .mockResolvedValue(
            params.readyV2Sources
              ? { cursorId: JSON.stringify(params.readyV2Sources) }
              : null,
          ),
      },
    },
    netBatch: vi.fn().mockResolvedValue([params.agents]),
  } as unknown as NetworkScope;
}

function makeV1Payment(
  overrides: Partial<MasumiTaskPaymentCandidate> = {},
): MasumiTaskPaymentCandidate {
  const payBy = NOW_MS + 60_000n;
  const submit = payBy + 60_000n;
  const unlock = submit + BigInt(7 * MS_PER_DAY);
  const ext = unlock + BigInt(7 * MS_PER_DAY);
  return {
    agentIdentifier: V1_AGENT_ID_LOWER,
    sellerVkey: REGISTERED_SELLER_VKEY,
    payByTime: payBy.toString(),
    submitResultTime: submit.toString(),
    unlockTime: unlock.toString(),
    externalDisputeUnlockTime: ext.toString(),
    Amounts: [{ unit: "", amount: "5000000" }],
    ...overrides,
  };
}

function makeV1Agent(overrides: Record<string, unknown> = {}) {
  return {
    id: "agent_v1",
    name: "Catalog Agent",
    blockchainIdentifier: V1_AGENT_ID_UPPER,
    status: AgentStatus.ONLINE,
    type: AgentEntryType.STANDARD,
    isShown: true,
    paymentType: PaymentType.WEB3_CARDANO_V1,
    pricing: {
      pricingType: PricingType.FIXED,
      fixedPricing: {
        amounts: [{ unit: "lovelace", amount: 5_000_000n }],
      },
    },
    paymentSources: [],
    ...overrides,
  };
}

const thirdPartyCtx: AuthenticationContext = {
  actor: "coworker",
  coworkerId: "cow_tp",
  vendorId: "ven_tp",
  trustTier: VendorTrustTier.THIRD_PARTY,
  legacyUnrestricted: false,
};

async function catchHttp(promise: Promise<unknown>) {
  try {
    await promise;
    throw new Error("Expected rejection");
  } catch (error) {
    expect(error).toBeInstanceOf(HTTPException);
    const httpErr = error as HTTPException;
    return {
      status: httpErr.status,
      kind: (httpErr.cause as { kind?: string } | undefined)?.kind,
      message: httpErr.message,
    };
  }
}

describe("verifyMasumiTaskPaymentCatalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPaymentInformationMock.mockResolvedValue({
      isErr: () => false,
      isOk: () => true,
      value: {
        sellerWallet: {
          address: "addr_test1seller",
          vkey: REGISTERED_SELLER_VKEY,
        },
      },
    });
  });
  it("matches V1 uppercase blockchainIdentifier case-insensitively and returns agentId", async () => {
    const scope = buildScope({ agents: [makeV1Agent()] });
    const result = await verifyMasumiTaskPaymentCatalog({
      scope,
      authContext: thirdPartyCtx,
      masumiPayment: makeV1Payment(),
      now: NOW,
    });
    expect(result).toEqual({
      agentId: "agent_v1",
      agentName: "Catalog Agent",
      sellerVkey: REGISTERED_SELLER_VKEY,
    });
  });

  it("rejects unlisted, offline, non-STANDARD, and FREE/DYNAMIC agents", async () => {
    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope: buildScope({ agents: [] }),
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment(),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope: buildScope({
              agents: [makeV1Agent({ status: AgentStatus.OFFLINE })],
            }),
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment(),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope: buildScope({
              agents: [makeV1Agent({ type: AgentEntryType.X402 })],
            }),
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment(),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope: buildScope({
              agents: [
                makeV1Agent({
                  pricing: {
                    pricingType: PricingType.FREE,
                    fixedPricing: null,
                  },
                }),
              ],
            }),
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment(),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);
  });

  it("requires isShown on Mainnet but allows hidden ONLINE agents on Preprod", async () => {
    const hiddenAgent = makeV1Agent({ isShown: false });
    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope: buildScope({ network: "mainnet", agents: [hiddenAgent] }),
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment(),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    const preprodResult = await verifyMasumiTaskPaymentCatalog({
      scope: buildScope({ network: "preprod", agents: [hiddenAgent] }),
      authContext: thirdPartyCtx,
      masumiPayment: makeV1Payment(),
      now: NOW,
    });
    expect(preprodResult.agentId).toBe("agent_v1");
  });

  it("rejects inflated Amounts and unknown asset units while allowing <= ceiling", async () => {
    const scope = buildScope({ agents: [makeV1Agent()] });
    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope,
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment({
              Amounts: [{ unit: "", amount: "5000001" }],
            }),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope,
            authContext: thirdPartyCtx,
            masumiPayment: makeV1Payment({
              Amounts: [{ unit: "deadbeef", amount: "1" }],
            }),
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    // Discounted amount <= registered passes
    const discounted = await verifyMasumiTaskPaymentCatalog({
      scope,
      authContext: thirdPartyCtx,
      masumiPayment: makeV1Payment({
        Amounts: [{ unit: "", amount: "4000000" }],
      }),
      now: NOW,
    });
    expect(discounted.agentId).toBe("agent_v1");
  });

  it("enforces V2 payment source binding and supportedPaymentSourceIndex disambiguation", async () => {
    const v2Agent = makeV1Agent({
      id: "agent_v2",
      blockchainIdentifier: V2_AGENT_IDENTIFIER,
      paymentType: PaymentType.WEB3_CARDANO_V2,
      paymentSources: [
        {
          sourceIndex: 0,
          address: V2_CONTRACT,
          pricingType: PricingType.FIXED,
          amounts: [{ unit: "lovelace", amount: 2_000_000n }],
        },
        {
          sourceIndex: 1,
          address: V2_CONTRACT,
          pricingType: PricingType.FIXED,
          amounts: [{ unit: "lovelace", amount: 8_000_000n }],
        },
      ],
    });
    const scope = buildScope({
      agents: [v2Agent],
      readyV2Sources: [
        { policyId: V2_POLICY, smartContractAddress: V2_CONTRACT },
      ],
    });
    const baseV2Payment = makeV1Payment({
      agentIdentifier: V2_AGENT_IDENTIFIER,
      paymentSourceType: "Web3CardanoV2",
      PaymentSource: {
        network: "Preprod",
        policyId: V2_POLICY,
        smartContractAddress: V2_CONTRACT,
      },
      Amounts: [{ unit: "", amount: "6000000" }],
    });

    // Missing index when 2 sources match -> 422
    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope,
            authContext: thirdPartyCtx,
            masumiPayment: baseV2Payment,
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    // Index 0 has ceiling 2 ADA, demanded 6 ADA -> 422
    expect(
      (
        await catchHttp(
          verifyMasumiTaskPaymentCatalog({
            scope,
            authContext: thirdPartyCtx,
            masumiPayment: { ...baseV2Payment, supportedPaymentSourceIndex: 0 },
            now: NOW,
          }),
        )
      ).status,
    ).toBe(422);

    // Index 1 has ceiling 8 ADA, demanded 6 ADA -> passes!
    const ok = await verifyMasumiTaskPaymentCatalog({
      scope,
      authContext: thirdPartyCtx,
      masumiPayment: { ...baseV2Payment, supportedPaymentSourceIndex: 1 },
      now: NOW,
    });
    expect(ok).toEqual({
      agentId: "agent_v2",
      agentName: "Catalog Agent",
      sellerVkey: REGISTERED_SELLER_VKEY,
    });
  });

  it("rejects Masumi payment when sellerVkey does not match the registered agent's seller wallet", async () => {
    const scope = buildScope({ agents: [makeV1Agent()] });
    const err = await catchHttp(
      verifyMasumiTaskPaymentCatalog({
        scope,
        authContext: thirdPartyCtx,
        masumiPayment: makeV1Payment({
          sellerVkey: "f".repeat(56),
        }),
        now: NOW,
      }),
    );
    expect(err.status).toBe(422);
  });

  it("fails closed when Masumi registry seller wallet verification fails", async () => {
    getPaymentInformationMock.mockResolvedValueOnce({
      isErr: () => true,
      isOk: () => false,
      error: "registry unavailable",
    });
    const scope = buildScope({ agents: [makeV1Agent()] });
    const err = await catchHttp(
      verifyMasumiTaskPaymentCatalog({
        scope,
        authContext: thirdPartyCtx,
        masumiPayment: makeV1Payment(),
        now: NOW,
      }),
    );
    expect(err.status).toBe(422);
  });

  it("enforces 7-day dispute floor for THIRD_PARTY coworkers", async () => {
    const scope = buildScope({ agents: [makeV1Agent()] });
    const payBy = NOW_MS + 60_000n;
    const submit = payBy + 60_000n;
    const shortUnlock = submit + BigInt(2 * MS_PER_DAY);

    const err = await catchHttp(
      verifyMasumiTaskPaymentCatalog({
        scope,
        authContext: thirdPartyCtx,
        masumiPayment: makeV1Payment({
          payByTime: payBy.toString(),
          submitResultTime: submit.toString(),
          unlockTime: shortUnlock.toString(),
          externalDisputeUnlockTime: (
            shortUnlock + BigInt(MS_PER_DAY)
          ).toString(),
        }),
        now: NOW,
      }),
    );
    expect(err.status).toBe(422);
    expect(err.kind).toBe(CORE_API_ERROR_KINDS.DISPUTE_WINDOW_TOO_SHORT);
  });
});
