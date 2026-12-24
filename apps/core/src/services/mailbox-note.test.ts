import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(import.meta.dirname, "..");

describe("Mailbox internal notes", () => {
  it("are read and written by these files only, none of which sends mail", () => {
    const files = globSync("**/*.ts", { cwd: SRC }).filter(
      (file) =>
        !file.endsWith(".test.ts") &&
        /mailbox-note\.service|mailboxThreadNote\b|mailbox_thread_note|\breadMailboxThread\b/.test(
          readFileSync(join(SRC, file), "utf8"),
        ),
    );
    expect(files.sort()).toEqual([
      "routes/v1/mailboxes/[id]/threads/[threadId]/get.ts",
      "routes/v1/mailboxes/[id]/threads/[threadId]/notes/[noteId]/delete.ts",
      "routes/v1/mailboxes/[id]/threads/[threadId]/notes/post.ts",
      "services/mailbox-close.service.ts",
      "services/mailbox-disconnect.service.ts",
      "services/mailbox-note.service.ts",
      "services/mailbox-read.service.ts",
    ]);
  });
});
