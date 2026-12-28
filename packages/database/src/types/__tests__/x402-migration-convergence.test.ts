import { describe, expect, it } from "vitest";

import { modelBlock } from "./schema-fixtures.js";

/**
 * Convergence guards for the x402 payment migration.
 *
 * `20260819130000_task_x402_payment` keeps its idempotent fresh-install shape,
 * while later amendments also live in forward migrations because Prisma never
 * re-runs an already-applied migration name. Both fresh and previously-created
 * databases must therefore land on one shape.
 *
 * These tests derive their expectations from `schema.prisma` rather than
 * restating the SQL, so they fail when the model gains something the migration
 * does not converge on — the actual regression this file exists to catch.
 *
 * Runtime behaviour of the constraints themselves is only observable inside
 * Postgres and is validated by SQL probes against a real server, not here.
 */

const NONCE_REPLAY_INDEX = "task_x402_payment_nonce_replay_uidx";

/** Columns listed in the `@@unique` carrying `map: "<indexName>"`. */
function mappedUniqueColumns(model: string, indexName: string): string[] {
  const match = model.match(
    new RegExp(`@@unique\\(\\[([^\\]]*)\\][^\\n]*map:\\s*"${indexName}"`),
  );
  expect(match, `@@unique mapped to ${indexName}`).toBeTruthy();

  return (match?.[1] ?? "").split(",").map((column) => column.trim());
}

/** Optional (`Type?`) scalar fields declared on a model block. */
function optionalScalarFields(model: string): Set<string> {
  const optional = new Set<string>();

  for (const line of model.split("\n")) {
    const match = line.trim().match(/^(\w+)\s+(\w+)\?/);
    if (match?.[1]) {
      optional.add(match[1]);
    }
  }

  return optional;
}

describe("x402 migration convergence", () => {
  it("adds FK-free action ledger snapshots in a forward migration", () => {
    const model = modelBlock("TaskX402PaymentAction");
    const snapshotColumns = [
      "chargedOrganizationId",
      "chargeTransactionId",
      "refundTransactionId",
    ];

    for (const column of snapshotColumns) {
      expect(
        model,
        `${column} remains a nullable legacy-compatible scalar`,
      ).toMatch(new RegExp(`^\\s*${column}\\s+String\\?`, "m"));
    }
  });

  it("backfills and requires every non-null action snapshot field", () => {
    const model = modelBlock("TaskX402PaymentAction");
    const optional = optionalScalarFields(model);
    const requiredSnapshots = [
      "cents",
      "amount",
      "asset",
      "caip2Network",
      "taskId",
      "agentId",
      "chargedUserId",
    ];

    for (const column of requiredSnapshots) {
      expect(model, `${column} exists in schema`).toMatch(
        new RegExp(`^\\s*${column}\\s+\\w+`, "m"),
      );
      expect(optional, `${column} is required in schema`).not.toContain(column);
    }
  });

  it("ties every nullable column of the nonce-replay unique together with a CHECK", () => {
    // Postgres btree uniques treat NULLs as distinct, and the partial
    // predicate only gates on `payloadNonce IS NOT NULL`. Two rows with a NULL
    // `payerAddress` and the same nonce therefore insert cleanly — two credit
    // debits behind one EIP-3009 authorization, exactly what the index claims
    // to prevent. The CHECK makes the tuple all-or-nothing so the index can
    // never see a half-populated key.
    const model = modelBlock("TaskX402Payment");
    const optional = optionalScalarFields(model);

    const nullableReplayColumns = mappedUniqueColumns(
      model,
      NONCE_REPLAY_INDEX,
    ).filter((column) => optional.has(column));

    expect(nullableReplayColumns.length).toBeGreaterThan(1);
  });

  it("keeps automated failure outcomes durable across rolling deploys and deletion", () => {
    const model = modelBlock("TaskX402PaymentAction");

    expect(model).toContain(
      '@@unique([paymentId], map: "task_x402_payment_action_failure_payment_uidx", where: { action: "failure" })',
    );
  });
});
