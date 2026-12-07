import type { Client } from "pg";
import { placementRecord } from "../network-rehearsal/record.js";

const PLACEMENT_EXISTS = `
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND c.relname = $2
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
