import type { Client } from "pg";
import { RehearsalError } from "./catalog.js";
import type { Summary } from "./checks.js";

export const networkCursorKeys = [
  "purchase-diff-sync:v2",
  "agents-sync-metadata:dynamic-pricing-v1",
  "cardano-v2-rail-readiness",
  "cardano-v2-rail-readiness-failure",
  "x402-buy-side-readiness",
  "x402-buy-side-readiness-failure",
] as const;
type BareKey = Exclude<
  (typeof networkCursorKeys)[number],
  `${"mainnet" | "preprod"}:${string}`
>;

export interface CursorRename {
  from: string;
  to: string;
  before: string;
  after: string;
}

export function renameCounts(count: number) {
  return `Network cursor keys renamed: ${count}; inventoried keys absent: ${networkCursorKeys.length - count}.`;
}

const rowDigest = "pg_catalog.md5(pg_catalog.row_to_json(s)::pg_catalog.text)";

export async function renameCursorKeys(db: Client): Promise<CursorRename[]> {
  const names: readonly BareKey[] = networkCursorKeys;
  const { rows } = await db.query<
    (CursorRename & { clash: null }) | { clash: string }
  >(
    `WITH clash AS (
       SELECT key FROM shared.sync_metadata WHERE key LIKE 'mainnet:%' ORDER BY key LIMIT 1
     ), original AS (
       SELECT s.id, s.key, ${rowDigest} AS before FROM shared.sync_metadata s
       WHERE s.key = ANY($1::pg_catalog.text[])
     ), renamed AS (
       UPDATE shared.sync_metadata s SET key = 'mainnet:' || original.key
       FROM original WHERE s.id = original.id AND NOT EXISTS (SELECT FROM clash)
       RETURNING original.key COLLATE pg_catalog."C" AS "from", s.key AS "to", original.before, ${rowDigest} AS after
     )
     SELECT NULL AS clash, renamed.* FROM renamed
     UNION ALL SELECT key, NULL, NULL, NULL, NULL FROM clash ORDER BY "from"`,
    [names],
  );
  return rows.map((row) => {
    if (row.clash !== null)
      throw new RehearsalError(
        `Network cursor key already exists: ${row.clash}.`,
      );
    const { from, to, before, after } = row;
    return { from, to, before, after };
  });
}

export async function restoreCursorKeys(db: Client, keys: CursorRename[]) {
  const { rows } = await db.query<{
    clash: string | null;
    key: string;
    digest: string;
  }>(
    `WITH recorded AS (
       SELECT * FROM ROWS FROM (pg_catalog.unnest($1::pg_catalog.text[]),
         pg_catalog.unnest($2::pg_catalog.text[]), pg_catalog.unnest($3::pg_catalog.text[]))
         r(old_key, new_key, after)
     ), clash AS (
       SELECT s.key FROM shared.sync_metadata s JOIN recorded r ON s.key = r.old_key
       ORDER BY s.key LIMIT 1
     ), restored AS (
       UPDATE shared.sync_metadata s SET key = r.old_key FROM recorded r
       WHERE s.key = r.new_key AND ${rowDigest} = r.after AND NOT EXISTS (SELECT FROM clash)
       RETURNING s.key, ${rowDigest} AS digest
     )
     SELECT NULL AS clash, restored.* FROM restored
     UNION ALL SELECT key, NULL, NULL FROM clash`,
    [keys.map((k) => k.from), keys.map((k) => k.to), keys.map((k) => k.after)],
  );
  if (rows[0]?.clash)
    throw new RehearsalError(
      `Network cursor key already exists: ${rows[0].clash}.`,
    );
  const restored = new Map(rows.map((row) => [row.key, row.digest]));
  for (const { from, to, before } of keys) {
    if (!restored.has(from))
      throw new RehearsalError(
        `Recorded Network cursor missing or changed: ${to}.`,
      );
    if (restored.get(from) !== before)
      throw new RehearsalError(`Restored Network cursor differs: ${from}.`);
  }
  if (rows.length !== keys.length)
    throw new RehearsalError("Restored Network cursor count differs.");
}

export function adjustedCursorSummary(
  summary: Summary,
  keys: CursorRename[],
): Summary {
  const halves = summary.checksum.split(":").map(BigInt);
  for (const [i, offset] of [0, 16].entries()) {
    const signed = (hex: string) =>
      BigInt.asIntN(64, BigInt(`0x${hex.slice(offset, offset + 16)}`));
    for (const { before, after } of keys)
      halves[i] += signed(after) - signed(before);
  }
  return { count: summary.count, checksum: halves.join(":") };
}
