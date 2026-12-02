import "@hono/zod-openapi";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { watchForStall } from "@/test/stall-report";

await vi.hoisted(async () => {
  const { useHistoricalTaskEventDatabase } = await import(
    "@/test/historical-task-event-database"
  );
  if (!process.env.READER_FIXTURE_FILE) await useHistoricalTaskEventDatabase();
});

import {
  comparedStates,
  postgres,
  readerFixture,
  readers,
  useReaderClock,
} from "@/test-fixtures/task-event-charge-readers";

await vi.hoisted(async () => {
  const { isSplitLayout } = await import("@/test/split-layout-pending");
  vi.stubEnv("NETWORK_PREPROD_ENABLED", String(isSplitLayout(process.env)));
});

// The fixture includes hostile rows beside the agreeing events used for comparison.
describe.runIf(postgres)("Task charge reader responses", () => {
  const fixture = readerFixture(true);
  it("records the response bodies on agreeing events", async () => {
    const w = fixture();
    const directory = process.env.READER_RESPONSES_OUT;
    if (directory) mkdirSync(directory, { recursive: true });
    const ids = new Map<string, string>();
    function save(name: string, body: string) {
      expect(body.length).toBeGreaterThan(0);
      const plain = body.replace(
        /[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/gi,
        (id) => {
          if (!ids.has(id)) ids.set(id, "<id " + (ids.size + 1) + ">");
          return ids.get(id)!;
        },
      );
      if (directory) writeFileSync(join(directory, name), plain);
    }
    const stall = watchForStall("reader responses", 100_000);
    useReaderClock();
    try {
      for (const state of comparedStates()) {
        for (const [name, read] of Object.entries(readers(w, state))) {
          stall.at(state + "-" + name);
          save(state + "-" + name, await read());
        }
      }
      for (const [name, id] of w.tasks)
        if (name.startsWith("bulk-")) {
          stall.at(name);
          save(name, await w.request("/tasks/" + id));
        }
    } finally {
      vi.useRealTimers();
    }
  }, 120_000);
});
