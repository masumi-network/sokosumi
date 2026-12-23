import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What closing and disconnecting do with each table that has a `mailboxId`.
 * A new table needs both decisions here; `delete` also needs the service's
 * `deleteMany`.
 */
const CLEANUP = {
  MailboxMember: { close: "delete", disconnect: "delete" },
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

  it.each(["close", "disconnect"] as const)(
    "%s deletes exactly the rows decided as delete",
    (action) => {
      const source = readFileSync(
        join(import.meta.dirname, `mailbox-${action}.service.ts`),
        "utf8",
      );
      for (const [model, decision] of Object.entries(CLEANUP)) {
        const delegate = model[0].toLowerCase() + model.slice(1);
        expect(source.includes(`.${delegate}.deleteMany(`), model).toBe(
          decision[action] === "delete",
        );
      }
    },
  );
});
