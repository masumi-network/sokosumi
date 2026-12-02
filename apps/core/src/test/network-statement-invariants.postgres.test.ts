import { Client } from "pg";
import { describe, expect, it } from "vitest";
import {
  expectScheduleLease,
  networkStatementInspector,
} from "./network-statement-invariants";
import { onSplitLayout, testSchemaNames } from "./split-layout";

const enabled = process.env.RUN_DATABASE_INTEGRATION_TESTS === "true";
const inspect = networkStatementInspector();

function claimRecording() {
  const names = testSchemaNames();
  const net = `"${names.DATABASE_SCHEMA_MAINNET}"`;
  const shared = `"${names.DATABASE_SCHEMA_SHARED}"`;
  const client = new Client();
  const texts = [
    "BEGIN",
    `SELECT id FROM ${net}.soko_bot_schedule WHERE id = $1::uuid FOR UPDATE`,
    `UPDATE ${net}.soko_bot_schedule SET enabled = enabled WHERE id = $1::uuid`,
    `INSERT INTO ${net}.soko_bot_schedule_run ("scheduleId", "leaseToken") VALUES ($1::uuid, $2)`,
    "COMMIT",
    `UPDATE ${shared}.soko_bot_turn SET "updatedAt" = CURRENT_TIMESTAMP WHERE id = $1::uuid`,
    `UPDATE ${net}.soko_bot_schedule_run SET "leaseToken" = $1, status = $2::${net}."SokoBotScheduleRunStatus" WHERE id = $3::uuid`,
  ];
  return {
    texts,
    statements: texts.map(() => [null, "COMPLETED"]),
    clients: texts.map(() => client),
  };
}

async function check(recording: ReturnType<typeof claimRecording>) {
  const entries = await inspect(recording, "mainnet");
  expectScheduleLease(entries, testSchemaNames().DATABASE_SCHEMA_MAINNET);
}

describe.skipIf(!enabled)(
  "Network statement invariants survive recording changes",
  () => {
    it.each(["extra SELECT", "independent reorder", "redundant read removed"])(
      "accepts a harmless %s",
      async (change) => {
        const recording = claimRecording();
        const reads = ["SELECT 1", "SELECT 2"];
        if (change === "extra SELECT") reads.push("SELECT 3");
        if (change === "independent reorder") reads.reverse();
        if (change === "redundant read removed") reads.pop();
        recording.texts.push(...reads);
        await check(recording);
      },
    );

    it("rejects a statement without a schema, naming the missing relation", async () => {
      const recording = claimRecording();
      recording.texts.push("SELECT id FROM soko_bot_schedule");
      await expect(check(recording)).rejects.toThrow(
        'relation "soko_bot_schedule" does not exist',
      );
    });

    it.skipIf(!onSplitLayout).each(["mainnet", "preprod"] as const)(
      "rejects a %s run reading the other Network's table",
      async (network) => {
        const recording = claimRecording();
        recording.texts = [
          `SELECT id FROM "${network === "mainnet" ? "preprod" : "mainnet"}".soko_bot_schedule`,
        ];
        await expect(inspect(recording, network)).rejects.toThrow(
          `${network} statement reaches`,
        );
      },
    );

    it("rejects a removed fence", async () => {
      const recording = claimRecording();
      recording.texts[1] = "SELECT 1";
      await expect(check(recording)).rejects.toThrow("Missing row-lock fence");
    });

    it("rejects a write moved before its fence", async () => {
      const recording = claimRecording();
      [recording.texts[1], recording.texts[2]] = [
        recording.texts[2],
        recording.texts[1],
      ];
      await expect(check(recording)).rejects.toThrow("precedes its");
    });

    it("rejects a removed claim/lease acquisition", async () => {
      const recording = claimRecording();
      recording.texts[3] = "SELECT 1";
      await expect(check(recording)).rejects.toThrow(
        "Missing claim/lease acquisition",
      );
    });

    it("rejects a removed release", async () => {
      const recording = claimRecording();
      recording.texts[6] = "SELECT 1";
      await expect(check(recording)).rejects.toThrow(
        "Missing completed-run lease release",
      );
    });

    it("rejects an unclassified relation with the inventory edit to make", async () => {
      const recording = claimRecording();
      recording.texts.push("SELECT * FROM pg_catalog.pg_class");
      await expect(check(recording)).rejects.toThrow(
        "Unclassified relation pg_catalog.pg_class: add pg_class to prisma/network-tables.json",
      );
    });
  },
);
