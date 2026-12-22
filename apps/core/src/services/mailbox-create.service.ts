import { parseArgs } from "node:util";

import type { Prisma } from "@sokosumi/database";

import { createInbox } from "@/clients/email.client";
import prisma from "@/lib/db/prisma";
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

const staleClaimWhere = () => ({
  state: MAILBOX_STATE.PROVISIONING,
  createdAt: { lt: new Date(Date.now() - STALE_CLAIM_MS) },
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
 * releases it ({@link releaseMailboxClaim}).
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

  let inboxId: string | null = null;
  let asked = false;
  try {
    const created = await throughWindow(() => {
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
    const inbox = await inspectInbox(
      { inboxId, historyAuthorized: null, allowReserved },
      env,
      id,
    );
    if (inbox.address !== address)
      refuse("Resend created the inbox with another address");
    const { count } = await prisma.mailbox.updateMany({
      where: {
        id,
        state: MAILBOX_STATE.PROVISIONING,
        workspaceId: { not: null },
      },
      data: { state: MAILBOX_STATE.ACTIVE, resendInboxId: inboxId },
    });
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
      error instanceof MailboxRegistrationRefused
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
      `The Mailbox is not active: ${why}. Do not create it again; an operator must release it first (mailbox-register.mts --reconcile ${id})`,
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

/** Reports claims no create can still finish. Repairs nothing (ADR 0098). */
export async function reportStaleMailboxClaims(): Promise<{ stale: number }> {
  const claims = await prisma.mailbox.findMany({
    where: staleClaimWhere(),
    select: { id: true },
    orderBy: { createdAt: "asc" },
    take: 20,
  });
  if (claims.length > 0)
    recordCoreWarning(
      { operation: "mailbox_provision" },
      {
        message: "Mailboxes wait for an operator to release them",
        why: "Resend did not confirm their inbox when they were created",
        fix: "Look each address up in Resend, then run mailbox-register.mts --reconcile <mailboxId>.",
      },
      { mailboxIds: claims.map(({ id }) => id) },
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

/** The unfinished Mailbox an operator is about to release. */
export async function planMailboxRelease(mailboxId: string) {
  const claim = await prisma.mailbox.findFirst({
    where: { id: mailboxId, ...staleClaimWhere() },
    select: { id: true, address: true, registrationReason: true },
  });
  if (!claim)
    refuse("No Mailbox with this id was left unfinished for five minutes");
  return claim;
}

/**
 * Closes an unfinished Mailbox and frees its address, keeping the row and the
 * reason as the record, as a disconnect does. Resend is not asked.
 */
export async function releaseMailboxClaim(
  claim: Awaited<ReturnType<typeof planMailboxRelease>>,
  reason: string,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.mailbox.updateMany({
      where: { id: claim.id, ...staleClaimWhere() },
      data: {
        state: MAILBOX_STATE.CLOSED,
        closedAt: new Date(),
        address: `${claim.address} (released ${claim.id})`,
        registrationReason: [claim.registrationReason, `Released: ${reason}`]
          .filter(Boolean)
          .join("\n"),
      },
    });
    if (count === 0) refuse("The Mailbox changed; look at it again");
    await tx.mailboxMember.deleteMany({ where: { mailboxId: claim.id } });
  });
}
