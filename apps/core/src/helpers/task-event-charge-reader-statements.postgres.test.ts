import "@hono/zod-openapi";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  if (!process.env.READER_FIXTURE_FILE) await useHistoricalTaskEventDatabase();
});

import { recordStatements } from "@/test/record-statements";
import { watchForStall } from "@/test/stall-report";
import {
  postgres,
  readerFixture,
  readers,
  useReaderClock,
} from "@/test-fixtures/task-event-charge-readers";

await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", String(isSplitLayout(process.env)));
});

// The fixture includes unlinked, disagreeing and deleted debits and two events of one debit.
describe.runIf(postgres)("Task charge reader statements", () => {
  const fixture = readerFixture(true);
  it("records every reader with its bound values", async () => {
    const directory = process.env.READER_STATEMENTS_OUT;
    if (directory) mkdirSync(directory, { recursive: true });
    const stall = watchForStall("reader statements", 45_000);
    useReaderClock();
    try {
      for (const [name, read] of Object.entries(readers(fixture(), "agree"))) {
        const log = recordStatements();
        stall.at(name, log.texts);
        try {
          await read();
          expect(log.texts.length).toBeGreaterThan(0);
          const statements = log.texts.map((text, i) => ({
            text,
            values: log.statements[i],
          }));
          if (directory)
            writeFileSync(
              join(directory, name + ".json"),
              JSON.stringify(statements, null, 2),
            );
        } finally {
          log.restore();
        }
      }
    } finally {
      vi.useRealTimers();
    }
  }, 60_000);
});
