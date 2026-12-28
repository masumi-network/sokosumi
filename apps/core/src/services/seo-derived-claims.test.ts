import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import { seoDerivedResultSchema } from "@/schemas/seo-derived.schema";
import { expectCoreLog } from "@/test/core-log";
import audit from "@/test-fixtures/seo-derived-audit-discovery.json";
import site from "@/test-fixtures/seo-derived-site-evidence.json";

const db = vi.hoisted(() => {
  const tx = {
    projectSeoAnalysis: { findFirst: vi.fn() },
    projectSeoObservation: { findUnique: vi.fn(), updateMany: vi.fn() },
    projectSeoDerivation: { updateMany: vi.fn() },
  };
  return {
    tx,
    findDerivation: vi.fn(),
    findOldest: vi.fn(),
    current: vi.fn(),
    $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
  };
});
vi.mock("./project-seo-store", () => ({ requireSeoOwner: vi.fn() }));
vi.mock("./seo-connections.service", () => ({
  resolveAuditSearchConsole: db.current,
  connectionVersion: ({ version }: { version: string }) => version,
}));
vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectSeoDerivation: {
      findUnique: db.findDerivation,
      findFirst: db.findOldest,
      updateMany: vi.fn(),
    },
    $transaction: db.$transaction,
  },
}));

import {
  claimSeoDerived as claimSeoDerivedForVendor,
  recordSeoDerivedResult as recordSeoDerivedResultForVendor,
} from "./seo-derived-claims";

const vendorId = randomUUID();
const claimSeoDerived = claimSeoDerivedForVendor.bind(null, vendorId);
const recordSeoDerivedResult = recordSeoDerivedResultForVendor.bind(
  null,
  vendorId,
);

const NOW = new Date("2026-11-30T09:00:00.000Z");
const derivationId = "11111111-1111-4111-8111-111111111111";

describe("recordSeoDerivedResult for an audit discovery", () => {
  const previous = getEnv().SEO_DERIVED_DISPATCH_ENABLED;
  const version = "1".repeat(64);
  const input = { ...audit.input, derivationId };
  const source = {
    project: {
      id: "project",
      workspaceId: "workspace",
      workspace: { organizationId: "org" },
    },
    ownerId: "owner",
    kind: "audit_search_performance",
    source: "search_console",
    sourceTaskId: "task",
    payload: { propertyId: input.property },
  };
  afterEach(() => {
    getEnv().SEO_DERIVED_DISPATCH_ENABLED = previous;
  });
  beforeEach(() => {
    getEnv().SEO_DERIVED_DISPATCH_ENABLED = true;
    db.tx.projectSeoObservation.findUnique.mockResolvedValue(source);
    db.tx.projectSeoAnalysis.findFirst.mockResolvedValue({
      request: {
        searchConsoleAccess: {
          cmo: true,
          propertyId: input.property,
          connectionVersion: version,
          includePageDiscovery: true,
        },
      },
    });
    db.current.mockClear().mockResolvedValue({ version });

    db.findDerivation.mockResolvedValue({
      id: derivationId,
      observationId: "observation-1",
      feed: "audit_discovery",
      state: "pending",
      claimedUntil: new Date(NOW.getTime() + 60_000),
      input: { ...audit.input, derivationId },
      result: null,
      updatedAt: NOW,
    });
    db.tx.projectSeoDerivation.updateMany.mockResolvedValue({ count: 1 });
  });

  it("allows a public link check only for its approved Task and with no Google inspection", async () => {
    db.tx.projectSeoObservation.findUnique.mockResolvedValue({
      ...source,
      kind: "site_evidence",
      source: "seo_worker",
    });
    db.tx.projectSeoAnalysis.findFirst.mockResolvedValue({
      request: { inspectRelated: true },
    });
    const row = {
      id: derivationId,
      observationId: "observation-1",
      feed: site.input.feed,
      attempts: 0,
      updatedAt: NOW,
    };
    const targets = site.input.targets.map(
      ({ google: _, ...target }) => target,
    );
    const plain = { ...row, input: { ...site.input, targets, derivationId } };
    db.findOldest
      .mockResolvedValueOnce({ ...row, input: { ...site.input, derivationId } })
      .mockResolvedValueOnce(plain);
    const claim = await claimSeoDerived([row.feed], NOW);
    expect(claim?.input).toEqual(plain.input);
    db.tx.projectSeoAnalysis.findFirst.mockResolvedValue({ request: {} });
    db.findOldest.mockResolvedValueOnce(plain).mockResolvedValueOnce(null);
    expect(await claimSeoDerived([row.feed], NOW)).toBeNull();
  });

  it("refuses a connection replaced between the claim and result", async () => {
    db.findOldest.mockResolvedValueOnce({
      id: derivationId,
      feed: input.feed,
      input,
      observationId: "observation-1",
      attempts: 0,
      updatedAt: NOW,
    });
    const claim = await claimSeoDerived([input.feed], NOW);
    expect(claim?.input).toEqual(input);
    db.current.mockResolvedValue({ version: "2".repeat(64) });
    await expect(
      recordSeoDerivedResult(
        claim!.claimId,
        seoDerivedResultSchema.parse({ ...audit.result, derivationId }),
        NOW,
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(db.tx.projectSeoObservation.updateMany).not.toHaveBeenCalled();
  });

  it("skips a mismatched input and refuses revoked access before returning anything", async () => {
    const row = {
      id: derivationId,
      feed: input.feed,
      input,
      observationId: "observation-1",
      attempts: 0,
      updatedAt: NOW,
    };
    db.findOldest
      .mockResolvedValueOnce({ ...row, id: "different" })
      .mockResolvedValueOnce(row)
      .mockResolvedValueOnce(null);
    db.current.mockResolvedValue(null);
    expect(await claimSeoDerived([input.feed], NOW)).toBeNull();
    expect(db.current).toHaveBeenCalledTimes(1);
  });

  it("refuses an expired lease even before the next worker claims it", async () => {
    await expect(
      recordSeoDerivedResult(
        "claim-1",
        seoDerivedResultSchema.parse({ ...audit.result, derivationId }),
        new Date(NOW.getTime() + 60000),
      ),
    ).rejects.toMatchObject({ status: 409 });
    expect(db.tx.projectSeoObservation.updateMany).not.toHaveBeenCalled();
  });

  it("logs a discovery it cannot store because the audit's stored payload fails its schema", async () => {
    db.tx.projectSeoObservation.findUnique
      .mockResolvedValueOnce(source)
      .mockResolvedValue({
        payload: { provider: "not a metrics payload" },
      });
    const warnings = expectCoreLog(
      "warn",
      "Could not store seo-bot's audit page discovery",
    );

    await expect(
      recordSeoDerivedResult(
        "claim-1",
        seoDerivedResultSchema.parse({ ...audit.result, derivationId }),
        NOW,
      ),
    ).resolves.toEqual({
      derivationId,
      feed: "audit_discovery",
      state: "derived",
    });
    expect(db.tx.projectSeoObservation.updateMany).not.toHaveBeenCalled();
    expect(warnings[0]?.event).toMatchObject({
      observationId: "observation-1",
    });
  });
});
