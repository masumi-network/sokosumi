import { beforeEach, describe, expect, it, vi } from "vitest";

import { seoDerivedResultSchema } from "@/schemas/seo-derived.schema";
import { expectCoreLog } from "@/test/core-log";
import audit from "@/test-fixtures/seo-derived-audit-discovery.json";

const db = vi.hoisted(() => {
  const tx = {
    projectSeoObservation: { findUnique: vi.fn(), updateMany: vi.fn() },
    projectSeoDerivation: { updateMany: vi.fn() },
  };
  return {
    tx,
    findDerivation: vi.fn(),
    $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
  };
});
vi.mock("@/lib/db/prisma", () => ({
  default: {
    projectSeoDerivation: { findUnique: db.findDerivation },
    $transaction: db.$transaction,
  },
}));

import { recordSeoDerivedResult } from "./seo-derived-claims";

const NOW = new Date("2026-11-30T09:00:00.000Z");
const derivationId = "11111111-1111-4111-8111-111111111111";

describe("recordSeoDerivedResult for an audit discovery", () => {
  beforeEach(() => {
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

  it("logs a discovery it cannot store because the audit's stored payload fails its schema", async () => {
    db.tx.projectSeoObservation.findUnique.mockResolvedValue({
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
