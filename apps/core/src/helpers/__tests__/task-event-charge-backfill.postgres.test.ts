import type { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  backfillDatabase,
  readChargeBackfill,
  seedBackfillEvents,
  seedBackfillTask,
} from "@/test/charge-link";
import { onSplitLayout } from "@/test/split-layout";

type Tag = "mainnet" | "preprod" | null;
type Payment = "none" | "same" | "other" | "wrong chain";
type Link = "none" | "same" | "other";
type Debit = "spend" | "zero" | "credit" | "missing";
interface Case {
  tag: Tag;
  debit: Debit;
  link: Link;
  claim: Payment;
  x402: Payment;
}
const payments: Payment[] = ["none", "same", "other", "wrong chain"];
function state(c: Case) {
  if (c.link !== "none") return c.link === "same" ? "linked" : "link_differs";
  if (c.debit === "missing") return "column_names_missing_debit";
  if (c.tag === "preprod") return "tagged_preprod";
  if (c.debit !== "spend") return "not_a_spend";
  if ([c.claim, c.x402].some((p) => p === "other" || p === "wrong chain"))
    return "claim_or_x402_contradicts";
  return c.tag === null ? "untagged_with_evidence" : "tagged_without_link";
}

async function digests(db: Client) {
  const { rows } = await db.query<{ name: string; identifier: string }>(
    "SELECT relname AS name, oid::regclass::text AS identifier FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p') ORDER BY relname",
  );
  const hashes: Record<string, string> = {};
  for (const { name, identifier } of rows) {
    const {
      rows: [row],
    } = await db.query(
      `SELECT md5(coalesce(string_agg(h,'' ORDER BY h),'')) AS digest FROM (SELECT md5(to_jsonb(t)::text) h FROM ${identifier} t) r`,
    );
    hashes[name] = row.digest;
  }
  return hashes;
}

describe.runIf(
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" && !onSplitLayout,
)("charge backfill on the deployed schema", () => {
  let copy: Awaited<ReturnType<typeof backfillDatabase>>;
  let db: Client;
  let task: string;
  let agent: string;

  beforeAll(async () => {
    copy = await backfillDatabase();
    db = await copy.connect();
    task = await seedBackfillTask(db);
    agent = uuidv7();
    await db.query(
      `INSERT INTO "AgentPricing" (id,"updatedAt","pricingType") VALUES ($1,now(),'FREE')`,
      [agent],
    );
    await db.query(
      `INSERT INTO "Agent" (id,"updatedAt","blockchainIdentifier",name,"lastUptimeCheck","uptimeCount","uptimeCheckCount","pricingId","isShown")
      VALUES ($1,now(),$1,$1,now(),1,1,$1,true)`,
      [agent],
    );
  }, 60000);

  afterAll(async () => {
    await db?.end();
    await copy?.drop();
  }, 60000);

  it("classifies every accepted combination, preserves the other tables and runs twice", async () => {
    // Removing only the legacy FK on our private copy admits the split stale-column shape.
    await db.query(
      'ALTER TABLE "taskEvent" DROP CONSTRAINT "taskEvent_transactionId_fkey"',
    );
    const expected = new Map<
      string,
      { network: Tag; linked: string | null; state: string }
    >();
    const refused = new Set<string>();
    const batch = await seedBackfillEvents(db, task, 120);
    for (const [i, id] of batch.ids.entries())
      expected.set(id, {
        network: "mainnet",
        linked: batch.debits[i],
        state: "untagged_with_evidence",
      });
    const neverCharged = new Map<string, Tag>();
    for (const tag of [null, "mainnet", "preprod"] as const) {
      const id = uuidv7();
      await db.query(
        'INSERT INTO "taskEvent" (id,"taskId","updatedAt",network) VALUES ($1,$2,now(),$3)',
        [id, task, tag],
      );
      neverCharged.set(id, tag);
    }
    await db.query("BEGIN");
    const cases = await db.query<Case>(
      `SELECT tag,debit,link,claim,x402
      FROM unnest(ARRAY[NULL,'mainnet','preprod']) tag
      CROSS JOIN unnest(ARRAY['spend','zero','credit','missing']) debit
      CROSS JOIN unnest(ARRAY['none','same','other']) link
      CROSS JOIN unnest($1::text[]) claim CROSS JOIN unnest($1::text[]) x402`,
      [payments],
    );
    expect(cases.rowCount).toBe(3 * 4 * 3 * 4 * 4);
    for (const c of cases.rows) {
      const { tag, debit, link, claim, x402 } = c;
      const id = uuidv7(),
        tx = uuidv7(),
        other = uuidv7();
      await db.query("SAVEPOINT candidate");
      try {
        await db.query(
          'INSERT INTO "Transaction" (id,"updatedAt",amount) VALUES ($1,now(),-2)',
          [other],
        );
        if (debit !== "missing")
          await db.query(
            'INSERT INTO "Transaction" (id,"updatedAt",amount) VALUES ($1,now(),$2)',
            [tx, { spend: -1, zero: 0, credit: 1 }[debit]],
          );
        await db.query(
          'INSERT INTO "taskEvent" (id,"taskId","transactionId",network,"updatedAt") VALUES ($1,$2,$3,$4,now())',
          [id, task, tx, tag],
        );
        if (link !== "none")
          await db.query(
            "INSERT INTO task_event_charge VALUES ($1,'mainnet',$2)",
            [id, link === "same" ? tx : other],
          );
        if (claim !== "none")
          await db.query(
            `INSERT INTO task_payment_claim (id,"updatedAt",network,"blockchainIdentifier","purchasePayload","taskEventId","transactionId") VALUES ($1,now(),$2,$1,'{}',$1,$3)`,
            [
              id,
              claim === "wrong chain" ? "Preprod" : "Mainnet",
              claim === "other" ? other : tx,
            ],
          );
        if (x402 !== "none")
          await db.query(
            `INSERT INTO task_x402_payment (id,"updatedAt","idempotencyKey","caip2Network",asset,amount,"payTo","taskId","agentId","taskEventId","transactionId") VALUES ($1::text,now(),$1::text,$2,'test','1','test',$3,$4,$1,$5)`,
            [
              id,
              x402 === "wrong chain" ? "eip155:1" : "eip155:8453",
              task,
              agent,
              x402 === "other" ? other : tx,
            ],
          );
        const s = state(c);
        const write =
          s === "untagged_with_evidence" || s === "tagged_without_link";
        expected.set(id, {
          network: write ? "mainnet" : tag,
          linked:
            write || link === "same" ? tx : link === "other" ? other : null,
          state: s,
        });
      } catch (error) {
        if ((error as { code: string }).code !== "23503") throw error;
        refused.add((error as { constraint: string }).constraint);
        await db.query("ROLLBACK TO candidate");
      }
      await db.query("RELEASE candidate");
    }
    await db.query("COMMIT");
    expect(refused).toEqual(
      new Set([
        "task_event_charge_taskEventId_network_fkey",
        "task_event_charge_transactionId_fkey",
        "task_payment_claim_transactionId_fkey",
        "task_x402_payment_transactionId_fkey",
      ]),
    );
    expect(new Set([...expected.values()].map((e) => e.state)).size).toBe(8);
    expect(
      (
        await db.query(
          'SELECT count(*)::int AS n FROM "taskEvent" WHERE "transactionId" IS NOT NULL',
        )
      ).rows[0].n,
    ).toBe(expected.size);
    const classification = (
      await db.query(`SELECT count(*) AS column_set,
  count(*) FILTER (WHERE s = 'linked') AS linked,
  count(*) FILTER (WHERE s = 'column_names_missing_debit') AS column_names_missing_debit,
  count(*) FILTER (WHERE s = 'tagged_preprod') AS tagged_preprod,
  count(*) FILTER (WHERE s = 'not_a_spend') AS not_a_spend,
  count(*) FILTER (WHERE s = 'claim_or_x402_contradicts') AS claim_or_x402_contradicts,
  count(*) FILTER (WHERE s = 'link_differs') AS link_differs,
  count(*) FILTER (WHERE s = 'untagged_with_evidence') AS untagged_with_evidence,
  count(*) FILTER (WHERE s = 'tagged_without_link') AS tagged_without_link,
  count(*) FILTER (WHERE s IS NULL) AS unclassified_must_be_0
FROM (
  SELECT CASE
    WHEN l."taskEventId" IS NOT NULL AND l."transactionId" = e."transactionId" AND l."network" = e."network" THEN 'linked'
    WHEN l."taskEventId" IS NOT NULL THEN 'link_differs'
    WHEN t."id" IS NULL THEN 'column_names_missing_debit'
    WHEN e."network" = 'preprod' THEN 'tagged_preprod'
    WHEN t."amount" >= 0 THEN 'not_a_spend'
    WHEN EXISTS (SELECT FROM "task_payment_claim" c WHERE c."taskEventId" = e."id"
           AND (c."transactionId" IS DISTINCT FROM e."transactionId" OR c."network" <> 'Mainnet'))
      OR EXISTS (SELECT FROM "task_x402_payment" x WHERE x."taskEventId" = e."id"
           AND (x."transactionId" IS DISTINCT FROM e."transactionId" OR x."caip2Network" <> 'eip155:8453')) THEN 'claim_or_x402_contradicts'
    WHEN e."network" IS NULL THEN 'untagged_with_evidence'
    WHEN e."network" = 'mainnet' THEN 'tagged_without_link'
  END AS s
  FROM "taskEvent" e
  LEFT JOIN "Transaction" t ON t."id" = e."transactionId"
  LEFT JOIN "task_event_charge" l ON l."taskEventId" = e."id"
  WHERE e."transactionId" IS NOT NULL
) q`)
    ).rows[0];
    const totals = new Map<string, number>();
    for (const { state: s } of expected.values())
      totals.set(s, (totals.get(s) ?? 0) + 1);
    expect(classification).toEqual({
      column_set: String(expected.size),
      unclassified_must_be_0: "0",
      ...Object.fromEntries([...totals].map(([key, n]) => [key, String(n)])),
    });
    const events = () =>
      db
        .query(
          `SELECT id, to_jsonb(e)-'network' AS row FROM "taskEvent" e ORDER BY id`,
        )
        .then((r) => r.rows);
    const before = await digests(db);
    const eventRows = await events();
    const sql = await readChargeBackfill();
    await db.query(sql);
    const after = await digests(db);
    expect(
      Object.keys(before)
        .filter((k) => before[k] !== after[k])
        .sort(),
    ).toEqual(["taskEvent", "task_event_charge"]);
    expect(await events()).toEqual(eventRows);
    const { rows } = await db.query(
      'SELECT e.id,e.network,l."transactionId" AS linked FROM "taskEvent" e LEFT JOIN task_event_charge l ON l."taskEventId"=e.id ORDER BY e.id',
    );
    for (const { id, network, linked } of rows) {
      expect({ network, linked }, id).toEqual(
        neverCharged.has(id)
          ? { network: neverCharged.get(id), linked: null }
          : {
              network: expected.get(id)?.network,
              linked: expected.get(id)?.linked,
            },
      );
    }
    await db.query(sql);
    expect(await digests(db)).toEqual(after);
  }, 60000);
});
