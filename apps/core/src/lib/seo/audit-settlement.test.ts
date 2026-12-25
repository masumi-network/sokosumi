import assert from "node:assert/strict";
import type { Prisma } from "@sokosumi/database";
import { seoCrawlNextPrice, seoFullAuditPrice } from "@sokosumi/utils";
import { describe, expect, it } from "vitest";

import {
  fullAuditBillingContext,
  fullAuditCharge,
  prepareAuditSettlement,
  requireSeparateAuditPurchaseAllowed,
} from "./audit-settlement";

const task = {
  id: "task-1",
  ownerId: "user-1",
  workspaceId: "workspace-1",
  organizationId: null,
  projectId: "project-1",
  assigneeId: "coworker-1",
  status: "RUNNING" as const,
};
const USD = 1_000_000;
const receipt = (dataForSeoMicroUsd: number) => ({
  version: 1 as const,
  gatewayMicroUsd: 0,
  directModelMicroUsd: 0,
  dataForSeoMicroUsd,
  otherApiMicroUsd: 0,
});

/** The one read settlement makes: the Task's analysis row. */
function txWith(kind: string, price: unknown) {
  const row = {
    id: "analysis-1",
    kind,
    request: { price, fullAuditBillingContext: fullAuditBillingContext(task) },
  };
  return {
    projectSeoAnalysis: { findUnique: async () => row },
  } as unknown as Prisma.TransactionClient;
}

const settle = (kind: string, price: unknown, credits: number, cost = 0) =>
  prepareAuditSettlement(
    txWith(kind, price),
    task,
    { status: "COMPLETED", credits, fullAuditCost: receipt(cost) },
    true,
  );

describe("crawl continuation settlement", () => {
  it("charges at least 100 credits and has no upper limit", () => {
    expect(fullAuditCharge(receipt(0), seoCrawlNextPrice())).toBe(100);
    // USD 20 of costs plus 50%: 3,000 credits, above the full audit's 750 cap of old approvals.
    expect(fullAuditCharge(receipt(20 * USD), seoCrawlNextPrice())).toBe(3000);
  });

  it("settles a crawl continuation on its own terms only", async () => {
    await expect(
      settle("crawl_next", seoCrawlNextPrice(), 100),
    ).resolves.toBeTypeOf("function");
    await expect(
      settle("crawl_next", seoFullAuditPrice(), 750),
    ).rejects.toThrow("must settle");
    await expect(
      settle("audit_full", seoCrawlNextPrice(), 100),
    ).rejects.toThrow("must settle");
  });

  it("refuses a charge that does not match the receipts", async () => {
    await expect(
      settle("crawl_next", seoCrawlNextPrice(), 100, 2 * USD),
    ).rejects.toThrow("does not match");
  });

  it("refuses a separate Task purchase", async () => {
    await expect(
      requireSeparateAuditPurchaseAllowed(
        txWith("crawl_next", seoCrawlNextPrice()),
        task.id,
      ),
    ).rejects.toThrow("charges once at completion");
  });
});

describe("operator recovery detail", () => {
  const recovery = {
    version: 1,
    brightData: { succeeded: 1, failed: 2, skipped: 3 },
    archive: { succeeded: 1, failed: 1, skipped: 0 },
    unresolved: 2,
    limitSkipped: 1,
    failures: [{ url: "https://example.com/blocked", reason: "unresolved" }],
  };

  it("keeps valid recovery on the completed audit without changing the charge", async () => {
    let stored: unknown;
    const tx = {
      projectSeoAnalysis: {
        findUnique: async () => ({
          id: "analysis-1",
          kind: "audit_full",
          request: {
            price: seoFullAuditPrice(),
            fullAuditBillingContext: fullAuditBillingContext(task),
          },
        }),
        update: async ({ data }: { data: { request: unknown } }) => {
          stored = data.request;
        },
      },
    } as unknown as Prisma.TransactionClient;
    const commit = await prepareAuditSettlement(
      tx,
      task,
      {
        status: "COMPLETED",
        credits: 750,
        fullAuditCost: receipt(0),
        fullAuditRecovery: recovery,
      } as Parameters<typeof prepareAuditSettlement>[2],
      true,
    );
    assert(typeof commit === "function");
    await commit("COMPLETED");
    expect(stored).toMatchObject({ fullAuditRecovery: recovery });
  });

  it("keeps recovery for a fixed-price audit completed by its worker", async () => {
    let stored: unknown;
    const tx = {
      projectSeoAnalysis: {
        findUnique: async () => ({
          id: "analysis-1",
          kind: "audit_full",
          request: { price: { kind: "fixed", credits: 750 } },
        }),
        update: async ({ data }: { data: { request: unknown } }) => {
          stored = data.request;
        },
      },
    } as unknown as Prisma.TransactionClient;
    const commit = await prepareAuditSettlement(
      tx,
      task,
      {
        status: "COMPLETED",
        credits: 750,
        fullAuditRecovery: recovery,
      } as Parameters<typeof prepareAuditSettlement>[2],
      false,
      undefined,
      undefined,
      true,
    );
    assert(typeof commit === "function");
    await commit("COMPLETED");
    expect(stored).toMatchObject({ fullAuditRecovery: recovery });
  });

  it.each([
    {
      ...recovery,
      failures: [
        {
          url: "https://example.com/blocked?token=secret",
          reason: "unresolved",
        },
      ],
    },
    {
      ...recovery,
      failures: Array.from({ length: 101 }, () => ({
        url: "https://example.com/blocked",
        reason: "limit",
      })),
    },
  ])(
    "drops invalid recovery while keeping the verified charge",
    async (invalid) => {
      let stored: Record<string, unknown> | undefined;
      const tx = {
        projectSeoAnalysis: {
          findUnique: async () => ({
            id: "analysis-1",
            kind: "audit_full",
            request: {
              price: seoFullAuditPrice(),
              fullAuditBillingContext: fullAuditBillingContext(task),
            },
          }),
          update: async ({
            data,
          }: {
            data: { request: Record<string, unknown> };
          }) => {
            stored = data.request;
          },
        },
      } as unknown as Prisma.TransactionClient;
      const commit = await prepareAuditSettlement(
        tx,
        task,
        {
          status: "COMPLETED",
          credits: 750,
          fullAuditCost: receipt(0),
          fullAuditRecovery: invalid,
        } as Parameters<typeof prepareAuditSettlement>[2],
        true,
      );
      assert(typeof commit === "function");
      await commit("COMPLETED");
      expect(stored).toHaveProperty("fullAuditCost", receipt(0));
      expect(stored).not.toHaveProperty("fullAuditRecovery");
    },
  );
});

describe("market pricing", () => {
  const markets = [
    { countryCode: "AT", languageCode: "de" },
    { countryCode: "FR", languageCode: "fr" },
  ];
  const price = {
    ...seoFullAuditPrice(),
    version: 2,
    markets,
    marketMinimumCredits: 500,
  };
  const cost = {
    ...receipt(3_500_001),
    version: 2 as const,
    gatewayMicroUsd: 5_000_001,
    markets: markets.map((m, i) => ({
      ...m,
      delivered: i === 0,
      microUsd: i ? 100000 : 3_400_001,
    })),
  };
  it("applies markup and rounds once per successful country, absorbing the failed country's cost", () => {
    expect(fullAuditCharge(cost, price)).toBe(751 + 511);
    expect(
      fullAuditCharge(
        {
          ...cost,
          gatewayMicroUsd: 0,
          markets: cost.markets.map((m) => ({ ...m, delivered: false })),
        },
        price,
      ),
    ).toBe(750);
    expect(
      fullAuditCharge(
        {
          ...cost,
          dataForSeoMicroUsd: 20000,
          markets: cost.markets.map((m) => ({
            ...m,
            delivered: true,
            microUsd: 10000,
          })),
        },
        price,
      ),
    ).toBe(1751);
  });
  it("refuses omissions, mismatched countries, mismatched versions and excessive allocations", () => {
    for (const invalid of [
      receipt(0),
      { ...cost, markets: cost.markets.slice(1) },
      { ...cost, markets: [...cost.markets].reverse() },
      { ...cost, dataForSeoMicroUsd: 1 },
    ])
      expect(() => fullAuditCharge(invalid, price)).toThrow();
    expect(() => fullAuditCharge(cost, seoFullAuditPrice())).toThrow();
  });
});
