import { createHash, randomUUID } from "node:crypto";
import type { Client } from "pg";
import { qualified } from "../../catalog.js";
import { networkCursorKeys } from "../../keys.js";

export async function seedCursorKeys(
  db: Client,
  present: readonly string[] = networkCursorKeys.slice(0, -2),
) {
  const names = [
    ...present,
    "soko-events-v2",
    `preprod:${present[0]}`,
    "fixture-unknown",
  ];
  const markers = names.map(() => randomUUID());
  await db.query(
    `INSERT INTO public.sync_metadata (id, key, "cursorId", "lastSyncedAt", "updatedAt")
     SELECT pg_catalog.gen_random_uuid(), key, marker, now(), now()
     FROM unnest($1::text[], $2::text[]) r(key, marker)`,
    [names, markers],
  );
  return { present, markers };
}

export async function cursorSnapshot(db: Client, schema: "public" | "shared") {
  return (
    await db.query<{ id: string; key: string; json: string }>(
      `SELECT s.id, s.key, row_to_json(s)::text AS json FROM ${qualified(schema, "sync_metadata")} s ORDER BY s.id`,
    )
  ).rows;
}

export function expectedCursorMove(
  original: Awaited<ReturnType<typeof cursorSnapshot>>,
  present: readonly string[],
) {
  const md5 = (input: string) => createHash("md5").update(input).digest("hex");
  const entries = original
    .filter((r) => present.includes(r.key))
    .map((r) => {
      const to = `mainnet:${r.key}`;
      const json = r.json.replace(
        `"key":${JSON.stringify(r.key)}`,
        `"key":${JSON.stringify(to)}`,
      );
      return {
        id: r.id,
        json,
        delta: { from: r.key, to, before: md5(r.json), after: md5(json) },
      };
    });
  const rows = original.map((r) => {
    const renamed = entries.find((e) => e.id === r.id);
    return renamed ? { ...r, key: renamed.delta.to, json: renamed.json } : r;
  });
  return {
    rows,
    keys: entries
      .map((e) => e.delta)
      .sort((a, b) => a.from.localeCompare(b.from)),
  };
}
