/**
 * Registers a Resend inbox the owner made in the dashboard as a Mailbox of an
 * Organization workspace, with its first roster member (ADR 0098, spec T6a).
 * Only an operator runs it, with production database access; no route does
 * this. It refuses unless MAILBOX_DOMAIN, CUSO_EMAIL_INBOX_ID and
 * CUSO_EMAIL_FROM are set, and asks before it writes.
 *
 *   pnpm --filter @sokosumi/core exec tsx scripts/mailbox-register.mts \
 *     --inbox <resendInboxId> --workspace <workspaceId> --member <userId> \
 *     --reason "<why>" [--access read|reply] [--operator <userId>] \
 *     [--history-authorized "<why earlier mail may be shown>"]
 *
 * `--reconcile <mailboxId>` for a stale PROVISIONING row arrives with admin
 * creation (ticket 06).
 */
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";

import { getEnv } from "../src/config/env";
import prisma from "../src/lib/db/prisma";
import {
  MailboxRegistrationRefused,
  planMailboxRegistration,
  registerMailbox,
} from "../src/services/mailbox-register.service";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    inbox: { type: "string" },
    workspace: { type: "string" },
    member: { type: "string" },
    access: { type: "string", default: "reply" },
    reason: { type: "string" },
    operator: { type: "string" },
    "history-authorized": { type: "string" },
  },
  strict: true,
});

try {
  if (!values.inbox || !values.workspace || !values.member || !values.reason)
    throw new MailboxRegistrationRefused(
      "--inbox, --workspace, --member and --reason are required",
    );
  const plan = await planMailboxRegistration(
    {
      inboxId: values.inbox,
      workspaceId: values.workspace,
      memberUserId: values.member,
      memberAccess: values.access === "read" ? "read" : "reply",
      reason: values.reason,
      historyAuthorized: values["history-authorized"] ?? null,
      operatorUserId: values.operator ?? null,
    },
    getEnv(),
  );
  console.log(
    `Register ${plan.address} ("${plan.displayName}") for ${plan.organizationName} (${plan.organizationSlug})` +
      ` with ${plan.input.memberUserId} (${plan.input.memberAccess})` +
      (plan.hasHistory ? ", showing the inbox's earlier mail" : "") +
      ". Check in Resend that forwarding is off.",
  );
  const readline = createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  const answer = await readline.question('Type "yes" to register: ');
  readline.close();
  if (answer.trim() !== "yes") {
    console.log("Nothing registered.");
  } else {
    const { mailboxId } = await registerMailbox(plan);
    console.log(`Registered Mailbox ${mailboxId}.`);
  }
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
}
