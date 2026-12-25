/**
 * Notes which threads of every live Mailbox Resend already keeps in archive,
 * spam or trash, from before Core followed folders. Until then they still
 * count as unread. Only an operator runs it, once, after the deploy that
 * follows folders, with production database access, the Mailbox Resend key and
 * REDIS_URL; nothing else calls it. It only reads from Resend, waits for the
 * shared Mailbox window, and can be repeated.
 *
 *   pnpm --filter @sokosumi/core exec tsx scripts/mailbox-fill-folders.mts --dry-run
 *   pnpm --filter @sokosumi/core exec tsx scripts/mailbox-fill-folders.mts
 */
import process from "node:process";
import prisma from "../src/lib/db/prisma";
import { getRedisRateLimitClient } from "../src/lib/redis";
import { fillMailboxThreadFolders } from "../src/services/mailbox-folder.service";

const args = process.argv.slice(2).filter((arg) => arg !== "--");
if (args.some((arg) => arg !== "--dry-run")) {
  console.error("Supported option: --dry-run");
  process.exit(1);
}
const dryRun = args.includes("--dry-run");
try {
  const { mailboxes, threads } = await fillMailboxThreadFolders({ dryRun });
  console.log(
    `Mailboxes: ${mailboxes}. Threads outside the inbox ${dryRun ? "found" : "noted"}: ${threads}.`,
  );
} catch (error) {
  // An error can name customer mail, so only its class (spec T16).
  console.error(`Failed: ${error instanceof Error ? error.name : "Error"}`);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  getRedisRateLimitClient()?.disconnect();
}
