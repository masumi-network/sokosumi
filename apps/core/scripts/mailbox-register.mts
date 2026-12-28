/**
 * Registers a Resend inbox the owner made in the dashboard as a Mailbox of an
 * Organization workspace, with its first roster member (ADR 0098, spec T6a).
 * Only an operator runs it, with production database access. Platform admins
 * do the same at `/admin/mailboxes`. It refuses unless MAILBOX_DOMAIN, CUSO_EMAIL_INBOX_ID and
 * CUSO_EMAIL_FROM are set, and asks before it writes. Its Resend calls take
 * slots of the shared Mailbox window, so it needs REDIS_URL too.
 *
 *   pnpm --filter @sokosumi/core exec tsx scripts/mailbox-register.mts \
 *     --inbox <resendInboxId> --workspace <workspaceId> --member <userId> \
 *     --reason "<why>" [--access read|reply] [--operator <userId>] \
 *     [--history-authorized "<why earlier mail may be shown>"] \
 *     [--allow-reserved "<why a reserved address may be used>"]
 *
 * A create at `/admin/mailboxes` that Resend did not confirm leaves a
 * PROVISIONING Mailbox, which nobody reads and which holds its address.
 * After looking the address up in Resend, release it:
 *
 *   pnpm --filter @sokosumi/core exec tsx scripts/mailbox-register.mts \
 *     --reconcile <mailboxId> --reason "<why>"
 *
 * That closes the row and frees the address. If Resend did make the inbox,
 * connect it then like any other, with every check of a registration; if not,
 * create the Mailbox again.
 */
import process from "node:process";
import { createInterface } from "node:readline/promises";

import { getEnv } from "../src/config/env";
import prisma from "../src/lib/db/prisma";
import { getRedisRateLimitClient } from "../src/lib/redis";
import {
  parseReleaseArgs,
  planMailboxRelease,
  releaseMailboxClaim,
} from "../src/services/mailbox-create.service";
import {
  MailboxRegistrationRefused,
  parseRegistrationArgs,
  planMailboxRegistration,
  registerMailbox,
  registrationSummary,
} from "../src/services/mailbox-register.service";

async function confirmed(question: string): Promise<boolean> {
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await readline.question(question);
  readline.close();
  return answer.trim() === "yes";
}

async function register(args: string[]) {
  const env = getEnv();
  const plan = await planMailboxRegistration(parseRegistrationArgs(args), env);
  console.log(registrationSummary(plan));
  if (!(await confirmed('Type "yes" to register: '))) {
    console.log("Nothing registered.");
    return;
  }
  const { mailboxId } = await registerMailbox(plan, env);
  console.log(`Registered Mailbox ${mailboxId}.`);
}

async function release(args: string[]) {
  const { mailboxId, reason } = parseReleaseArgs(args);
  const claim = await planMailboxRelease(mailboxId);
  console.log(
    `Release ${claim.address}, whose creation did not finish. ` +
      (claim.resendInboxId
        ? `Resend made inbox ${claim.resendInboxId}, which stays there.`
        : "No inbox was confirmed; look the address up in Resend."),
  );
  if (!(await confirmed('Type "yes" to release: '))) {
    console.log("Nothing released.");
    return;
  }
  await releaseMailboxClaim(claim, reason);
  console.log(`Released Mailbox ${claim.id}.`);
}

try {
  const args = process.argv.slice(2);
  await (args.some((arg) => arg.startsWith("--reconcile"))
    ? release(args)
    : register(args));
} catch (error) {
  // A refusal is ours to print; anything else prints its class only (spec T16).
  console.error(
    error instanceof MailboxRegistrationRefused
      ? `Refused: ${error.message}`
      : `Failed: ${error instanceof Error ? error.name : "Error"}`,
  );
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
  getRedisRateLimitClient()?.disconnect();
}
