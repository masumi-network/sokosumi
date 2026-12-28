import {
  networkCursorKeys,
  renameCursorKeys,
} from "@sokosumi/database/network-rehearsal";
import { Client } from "pg";
import { v7 as uuidv7 } from "uuid";
import { expect, onTestFinished } from "vitest";
import { onSplitLayout, testSchemaNames } from "./split-layout";

export const layoutKey = (name: string) =>
  onSplitLayout ? `mainnet:${name}` : name;

export const recordedCursorReviver = onSplitLayout
  ? (_field: string, value: unknown) =>
      networkCursorKeys.some((name) => name === value)
        ? `mainnet:${value}`
        : value
  : undefined;

export async function cursorObserver(url: string) {
  const db = new Client(url);
  await db.connect();
  onTestFinished(() => db.end());
  const table = `"${testSchemaNames().DATABASE_SCHEMA_SHARED}".sync_metadata`;
  const rows = async () =>
    (
      await db.query<{
        key: string;
        cursorId: string | null;
        lastSyncedAt: Date;
        content: string;
      }>(`SELECT key, "cursorId", "lastSyncedAt", (to_jsonb(s) - 'key')::text AS content
     FROM ${table} s ORDER BY id`)
    ).rows;

  return {
    rows,
    async rehearseRename() {
      // The other syncs' rows complete the mover's inventory in this route's database.
      await db.query(
        `INSERT INTO ${table} (id, key, "cursorId", "lastSyncedAt", "updatedAt")
        SELECT id, 'mainnet:' || name, gen_random_uuid()::text, now(), now()
        FROM unnest($1::text[], $2::text[]) AS seed(name, id) ON CONFLICT (key) DO NOTHING`,
        [networkCursorKeys, networkCursorKeys.map(() => uuidv7())],
      );
      const before = await rows();
      expect(before.map((row) => row.key).sort()).toEqual(
        networkCursorKeys.map(layoutKey).sort(),
      );
      await db.query(
        `UPDATE ${table} SET key = substring(key from 9) WHERE key = ANY($1::text[])`,
        [networkCursorKeys.map(layoutKey)],
      );
      expect((await rows()).map((row) => row.key).sort()).toEqual(
        [...networkCursorKeys].sort(),
      );
      await renameCursorKeys(db);
      expect(JSON.stringify(await rows()) === JSON.stringify(before)).toBe(
        true,
      );
    },
  };
}
