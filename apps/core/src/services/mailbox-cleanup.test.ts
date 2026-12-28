import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What closing and disconnecting do with each table that has a `mailboxId`.
 * A new table needs both decisions here, and its rows asserted in
 * `mailbox-close.postgres.test.ts`.
 */
const CLEANUP = {
  MailboxMember: { close: "delete", disconnect: "delete" },
  MailboxNewMailSubscription: { close: "delete", disconnect: "delete" },
  MailboxSavedDraft: { close: "delete", disconnect: "delete" },
  MailboxThread: { close: "delete", disconnect: "delete" },
  MailboxThreadNote: { close: "delete", disconnect: "delete" },
  MailboxThreadReadState: { close: "delete", disconnect: "delete" },
  // A disconnect keeps the email rows as the audit record (spec, Disconnect).
  MailboxEmail: { close: "delete", disconnect: "keep" },
} as const;

const schemaDir = join(
  import.meta.dirname,
  "../../../../packages/database/prisma",
);
const tables = readdirSync(schemaDir)
  .filter((file) => file.endsWith(".prisma"))
  .flatMap((file) => [
    ...readFileSync(join(schemaDir, file), "utf8").matchAll(
      /^model (\w+) \{\n([\s\S]*?)^\}/gm,
    ),
  ])
  .filter(([, , body]) => /^\s+mailboxId\s/m.test(body))
  .map(([, model]) => model);

describe("Mailbox cleanup", () => {
  it("has a close and disconnect decision for every table with mailboxId", () => {
    expect(tables.sort()).toEqual(Object.keys(CLEANUP).sort());
  });
});
