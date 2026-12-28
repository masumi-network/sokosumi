import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CORE = join(import.meta.dirname, "../../..");

/** Where Soko Bot turns, tools and context are built. */
const SOKO_BOT_SOURCES = [
  "src/soko-bot-runner/**/*.ts",
  "src/lib/soko-bot/**/*.ts",
  "src/services/soko-bot*.ts",
  "src/services/soko-bot*/**/*.ts",
  "src/routes/v1/soko-bot*/**/*.ts",
];

/** The Mailbox module: its access, reads, handler and Resend helpers. */
const MAILBOX_IMPORT =
  /from\s+["'][^"']*(lib\/mailbox\/|clients\/mailbox-resend\.client|services\/mailbox-|\.\/mailbox-|routes\/v1\/mailboxes)|\b(mailboxThreadNote|mailbox_thread_note|mailboxSavedDraft|mailbox_saved_draft|listInboxThreadMessages|getMailboxReceivedEmail|readMailboxRawEmail|listInboxThreads|getInboxThreadMessage|streamReceivedEmailAttachment)\b/;

describe("Mailbox and Soko Bot", () => {
  it("no Soko Bot module reaches Mailbox content, tools or context (ADR 0098)", () => {
    const files = SOKO_BOT_SOURCES.flatMap((pattern) =>
      globSync(pattern, { cwd: CORE }),
    );
    expect(files.length).toBeGreaterThan(50);
    const offenders = files.filter((file) =>
      MAILBOX_IMPORT.test(readFileSync(join(CORE, file), "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
