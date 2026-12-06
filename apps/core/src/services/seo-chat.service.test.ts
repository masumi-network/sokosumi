import type { SeoAuditChatTurn } from "@sokosumi/database";
import { afterEach, describe, expect, it, vi } from "vitest";

import { getEnv } from "@/config/env";
import type { SharedDb } from "@/lib/db/network-scope";

import {
  seoChatTurnInclude,
  withSeoChatTransactions,
} from "./seo-chat.service";

const originalSchemas = {
  shared: getEnv().DATABASE_SCHEMA_SHARED,
  mainnet: getEnv().DATABASE_SCHEMA_MAINNET,
  preprod: getEnv().DATABASE_SCHEMA_PREPROD,
};

function setLayout(shared: string, mainnet: string, preprod: string) {
  const env = getEnv();
  env.DATABASE_SCHEMA_SHARED = shared;
  env.DATABASE_SCHEMA_MAINNET = mainnet;
  env.DATABASE_SCHEMA_PREPROD = preprod;
}

function makeTurn(
  overrides: Partial<SeoAuditChatTurn> & {
    transaction?: { amount: bigint } | null;
  } = {},
) {
  const now = new Date("2026-12-06T00:00:00.000Z");
  return {
    id: "turn-1",
    auditId: "audit-1",
    userId: "user-1",
    visibility: "PRIVATE",
    idempotencyKey: "key-1",
    requestHash: "hash-1",
    question: "What should I check?",
    response: "Review this page.",
    actions: [],
    scopeSnapshot: {
      name: "All pages",
      pageIds: [],
      scopeId: null,
      version: 0,
      from: null,
      to: null,
    },
    status: "completed",
    model: "google/gemini-3.8-flash",
    costUsd: 0.001234,
    usage: null,
    transactionId: null,
    leaseExpiresAt: now,
    createdAt: now,
    completedAt: now,
    user: { id: "user-1", name: "Author" },
    ...overrides,
  };
}

describe("SEO chat transaction hydration", () => {
  afterEach(() => {
    setLayout(
      originalSchemas.shared,
      originalSchemas.mainnet,
      originalSchemas.preprod,
    );
  });

  it("keeps the Prisma transaction include and skips raw SQL on today's layout", async () => {
    setLayout("public", "public", "public");
    expect(seoChatTurnInclude()).toEqual({
      user: { select: { id: true, name: true } },
      transaction: { select: { amount: true } },
    });
    const $queryRaw = vi.fn();
    const db = { $queryRaw } as unknown as SharedDb;
    const charged = makeTurn({
      id: "turn-charged",
      transactionId: "tx-1",
      transaction: { amount: -1_234_000_000n },
    });
    const uncharged = makeTurn({
      id: "turn-uncharged",
      transactionId: null,
      transaction: null,
    });

    const result = await withSeoChatTransactions(db, [charged, uncharged]);

    expect($queryRaw).not.toHaveBeenCalled();
    expect(result.map((row) => row.transaction)).toEqual([
      { amount: -1_234_000_000n },
      null,
    ]);
  });

  it("omits the transaction include on the split layout and skips raw SQL when no turn has a transactionId", async () => {
    setLayout("shared", "mainnet", "preprod");
    expect(seoChatTurnInclude()).toEqual({
      user: { select: { id: true, name: true } },
    });
    const $queryRaw = vi.fn();
    const db = { $queryRaw } as unknown as SharedDb;
    const reserved = makeTurn({ transactionId: null });

    const result = await withSeoChatTransactions(db, [reserved]);

    expect($queryRaw).not.toHaveBeenCalled();
    expect(result[0]?.transaction).toBeNull();
  });

  it("loads only the referenced Mainnet transaction rows on the split layout and preserves missing rows as null", async () => {
    setLayout("shared", "mainnet", "preprod");
    const $queryRaw = vi.fn(async () => [
      { id: "tx-1", amount: "-1234000000" },
      { id: "tx-2", amount: -1_000_000_000n },
    ]);
    const db = { $queryRaw } as unknown as SharedDb;
    const turns = [
      makeTurn({ id: "t1", transactionId: "tx-1" }),
      makeTurn({ id: "t2", transactionId: null }),
      makeTurn({ id: "t3", transactionId: "tx-missing" }),
      makeTurn({ id: "t4", transactionId: "tx-2" }),
    ];

    const result = await withSeoChatTransactions(db, turns);

    expect($queryRaw).toHaveBeenCalledTimes(1);
    expect(result.map((row) => row.transaction)).toEqual([
      { amount: -1_234_000_000n },
      null,
      null,
      { amount: -1_000_000_000n },
    ]);
  });
});
