import { parseArgs } from "node:util";

import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { HTTPException } from "hono/http-exception";

import { createInbox } from "@/clients/email.client";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";
import { createCoreLogger, recordCoreWarning } from "@/lib/evlog";
import { MAILBOX_STATE, type MailboxAccess } from "@/lib/mailbox/config";
import { messageSafeErrorFields } from "@/lib/safe-error-fields";
import {
  checkMailboxAddress,
  insertMailbox,
  inspectInbox,
  MailboxRegistrationRefused,
  type RegistrationEnv,
  refuse,
  requireRegistrationEnv,
  throughWindow,
} from "./mailbox-register.service";

const CREATE_TIMEOUT_MS = 15_000;

/** By then a create has ended; one that has not finds its claim released. */
const STALE_CLAIM_MS = 5 * 60_000;

/**
 * What an operator must reconcile: a claim no create finished, and a released
 * claim whose create still made an inbox. A CLOSED row holds an inbox id only
 * then; a disconnect clears it.
 */
const unreconciledWhere = () => ({
  OR: [
    {
      state: MAILBOX_STATE.PROVISIONING,
      createdAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) },
    },
    { state: MAILBOX_STATE.CLOSED, resendInboxId: { not: null } },
  ],
});

export interface MailboxCreateInput {
  localPart: string;
  displayName: string;
  workspaceId: string;
  memberUserId: string;
  memberAccess: MailboxAccess;
  reason: string;
  /** Why a reserved address may be used, if it is one. Never Cuso's. */
  allowReserved: string | null;
  operatorUserId: string;
}

/** The status of a refusal that proves Resend made no inbox, or null. */
function refusedStatus(error: unknown): number | null {
  if (!(error instanceof Error) || !("statusCode" in error)) return null;
  const { statusCode } = error;
  return typeof statusCode === "number" &&
    statusCode >= 400 &&
    statusCode < 500 &&
    statusCode !== 408
    ? statusCode
    : null;
}

/**
 * Creates a Mailbox with a new Resend inbox (spec "Provisioning"). A
 * PROVISIONING row claims the address first, so Core asks Resend once per
 * address. Core never adopts an inbox that exists: Resend's 409 deletes the
 * claim. When Resend's answer is lost, or the new inbox does not pass a
 * registration's checks, the claim stays, nobody reads it, and an operator
 * releases it ({@link releaseMailboxClaim}). `mayStillWrite` throws when the
 * admin may no longer create: it runs in the claim, before Resend is asked and
 * in the activation, each time with the admin's User row locked.
 */
export async function createMailbox(
  input: MailboxCreateInput,
  env: RegistrationEnv,
  mayStillWrite: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<{ id: string; address: string }> {
  const { domain } = requireRegistrationEnv(env);
  const { displayName, workspaceId, operatorUserId, allowReserved } = input;
  const address = `${input.localPart}@${domain}`;
  const isReserved = checkMailboxAddress(address, allowReserved, env);

  const id = await insertMailbox(
    input,
    {
      address,
      displayName,
      resendInboxId: null,
      state: MAILBOX_STATE.PROVISIONING,
      registrationReason: isReserved
        ? `${input.reason}\nReserved address allowed: ${allowReserved}`
        : input.reason,
    },
    mayStillWrite,
  );

  const asAdmin = <T>(run: (tx: Prisma.TransactionClient) => Promise<T>) =>
    retriedTransaction(async (tx) => {
      // Users before the Mailbox, the order of every roster write.
      await tx.$executeRaw`SELECT "id" FROM ${sharedTable("user")} WHERE "id" = ${operatorUserId} FOR SHARE`;
      await mayStillWrite(tx);
      return run(tx);
    }, "The write kept colliding with another change");

  let inboxId: string | null = null;
  let asked = false;
  try {
    const created = await throughWindow(async () => {
      await asAdmin(async () => {});
      asked = true;
      return createInbox(
        {
          emailAddress: address,
          name: displayName,
          fromName: displayName,
          forwarding: false,
        },
        AbortSignal.timeout(CREATE_TIMEOUT_MS),
      );
    });
    inboxId = created.id;
    // Whatever the state: a claim released meanwhile still names its inbox.
    await prisma.mailbox.updateMany({
      where: { id },
      data: { resendInboxId: inboxId },
    });
    const inbox = await inspectInbox(
      { inboxId, historyAuthorized: null, allowReserved },
      env,
      id,
    );
    if (inbox.address !== address)
      refuse("Resend created the inbox with another address");
    const { count } = await asAdmin((tx) =>
      tx.mailbox.updateMany({
        where: {
          id,
          state: MAILBOX_STATE.PROVISIONING,
          resendInboxId: created.id,
          workspaceId: { not: null },
        },
        data: { state: MAILBOX_STATE.ACTIVE },
      }),
    );
    if (count === 0) refuse("The Mailbox was released or its team is gone");
  } catch (error) {
    const status = inboxId ? null : refusedStatus(error);
    if (!asked || status !== null) {
      await prisma.mailbox.deleteMany({
        where: { id, state: MAILBOX_STATE.PROVISIONING },
      });
      if (status === null) throw error;
      refuse(
        status === 409
          ? "Resend already has an inbox with this address. Connect that inbox instead"
          : `Resend refused to create the inbox (status ${status})`,
      );
    }
    const why =
      error instanceof MailboxRegistrationRefused ||
      error instanceof HTTPException
        ? error.message
        : "Resend or the database did not confirm the new inbox";
    recordCoreWarning(
      { operation: "mailbox_provision", mailboxId: id, workspaceId, inboxId },
      {
        message: "A new Mailbox was not activated",
        why,
        fix: `Look the address up in Resend, then run mailbox-register.mts --reconcile ${id}.`,
      },
      { failure: messageSafeErrorFields(error) },
    );
    refuse(
      `The Mailbox is not active: ${why}.${inboxId ? ` Resend made inbox ${inboxId}.` : ""} Do not create it again; an operator must release it first (mailbox-register.mts --reconcile ${id})`,
    );
  }
  // Ids only (spec T16).
  createCoreLogger({
    operation: "mailbox_provision",
    mailboxId: id,
    workspaceId,
    memberUserId: input.memberUserId,
    operatorUserId,
  }).emit();
  return { id, address };
}

/** Reports what an operator must reconcile. Repairs nothing (ADR 0098). */
export async function reportStaleMailboxClaims(): Promise<{ stale: number }> {
  const claims = await prisma.mailbox.findMany({
    where: unreconciledWhere(),
    select: { id: true, resendInboxId: true },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  if (claims.length > 0)
    recordCoreWarning(
      { operation: "mailbox_provision" },
      {
        message: "Mailboxes wait for an operator to release them",
        why: "Their inbox was not confirmed, or was made after their release",
        fix: "Look each address up in Resend, then run mailbox-register.mts --reconcile <mailboxId>.",
      },
      { mailboxes: claims },
    );
  return { stale: claims.length };
}

export function parseReleaseArgs(args: string[]) {
  const { values } = parseArgs({
    args: args.filter((arg) => arg !== "--"),
    options: { reconcile: { type: "string" }, reason: { type: "string" } },
    strict: true,
  });
  const reason = values.reason?.trim();
  if (!values.reconcile || !reason)
    refuse("--reconcile and --reason are required");
  return { mailboxId: values.reconcile, reason };
}

/** The Mailbox an operator is about to release, with the inbox to look at. */
export async function planMailboxRelease(mailboxId: string) {
  const claim = await prisma.mailbox.findFirst({
    where: { id: mailboxId, ...unreconciledWhere() },
    select: {
      id: true,
      state: true,
      address: true,
      resendInboxId: true,
      registrationReason: true,
    },
  });
  if (!claim)
    refuse("No Mailbox with this id was left unfinished for five minutes");
  return claim;
}

/**
 * Closes an unfinished Mailbox and frees its address and inbox, keeping the
 * row, the inbox id and the reason as the record, as a disconnect does. Resend
 * is not asked and keeps the inbox.
 */
export async function releaseMailboxClaim(
  claim: Awaited<ReturnType<typeof planMailboxRelease>>,
  reason: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.mailbox.updateMany({
      // Only what the operator was shown: an inbox may have arrived since.
      where: {
        id: claim.id,
        state: claim.state,
        resendInboxId: claim.resendInboxId,
      },
      data: {
        ...(claim.state === MAILBOX_STATE.PROVISIONING && {
          state: MAILBOX_STATE.CLOSED,
          closedAt: new Date(),
          address: `${claim.address} (released ${claim.id})`,
        }),
        resendInboxId: null,
        registrationReason: [
          claim.registrationReason,
          claim.resendInboxId
            ? `Released from inbox ${claim.resendInboxId}: ${reason}`
            : `Released: ${reason}`,
        ]
          .filter(Boolean)
          .join("\n"),
      },
    });
    if (count === 0) refuse("The Mailbox changed; look at it again");
    await tx.mailboxMember.deleteMany({ where: { mailboxId: claim.id } });
  });
}
