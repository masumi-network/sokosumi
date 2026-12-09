import type { Client } from "pg";
import { placementRecord } from "../network-rehearsal/placement.js";

const PLACEMENT_EXISTS = `
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace
    WHERE n.nspname OPERATOR(pg_catalog.=) $1 AND c.relname OPERATOR(pg_catalog.=) $2
  ) AS placed
`;

export async function refuseLegacyDeployOnPlacedDatabase(
  db: Pick<Client, "query">,
): Promise<void> {
  const result = await db.query<{ placed: unknown }>(PLACEMENT_EXISTS, [
    placementRecord.schema,
    placementRecord.name,
  ]);
  if (
    !Array.isArray(result?.rows) ||
    result.rows.length !== 1 ||
    result.rows[0]?.placed !== false
  ) {
    throw new Error("legacy deploy refused: placed database");
  }
}
