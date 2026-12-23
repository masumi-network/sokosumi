import { parseArgs } from "node:util";

import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import {
  getInbox,
  getInboxAgent,
  isMailboxResendFailure,
  listInboxes,
  listInboxThreads,
  type Patience,
} from "@/clients/mailbox-resend.client";
import type { EnvConfig } from "@/config/env";
import { isPrismaUniqueViolation } from "@/helpers/prisma";
import prisma from "@/lib/db/prisma";
import { retriedTransaction } from "@/lib/db/transaction";

import { createCoreLogger } from "@/lib/evlog";
import { inboxDisplayName } from "@/lib/mailbox/address";
import {
  MAILBOX_ACCESS,
  MAILBOX_STATE,
  MAILBOXES_PER_WORKSPACE,
  type MailboxAccess,
  RESERVED_MAILBOX_LOCAL_PARTS,
} from "@/lib/mailbox/config";

export interface MailboxRegistrationInput {
  inboxId: string;
  workspaceId: string;
  /** The first roster member's user id. */
  memberUserId: string;
  memberAccess: MailboxAccess;
  reason: string;
  /** Why the inbox's earlier mail may be shown to this team, if it has any. */
  historyAuthorized: string | null;
  /** Why a reserved address may be registered, if it is one. Never Cuso's. */
  allowReserved: string | null;
  operatorUserId: string | null;
}

export interface MailboxRegistrationPlan {
  input: MailboxRegistrationInput;
  address: string;
  displayName: string;
  organizationName: string;
  organizationSlug: string;
  memberName: string;
  memberEmail: string;
  hasHistory: boolean;
  isReserved: boolean;
}

/** A refusal the operator reads; it names no address. */
export class MailboxRegistrationRefused extends Error {
  override name = "MailboxRegistrationRefused";

  constructor(
    message: string,
    /** Set when a stated reason would lift the refusal. */
    readonly kind?: string,
  ) {
    super(message);
  }
}

export function refuse(message: string, kind?: string): never {
  throw new MailboxRegistrationRefused(message, kind);
}

export type RegistrationEnv = Pick<
  EnvConfig,
  "MAILBOX_DOMAIN" | "CUSO_EMAIL_INBOX_ID" | "CUSO_EMAIL_FROM"
>;

/**
 * The operator's flags as a registration input. Refuses a missing flag or an
 * `--access` other than read or reply before anything calls Resend.
 */
export function parseRegistrationArgs(
  args: string[],
): MailboxRegistrationInput {
  const { values } = parseArgs({
    args: args.filter((arg) => arg !== "--"),
    options: {
      inbox: { type: "string" },
      workspace: { type: "string" },
      member: { type: "string" },
      access: { type: "string", default: "reply" },
      reason: { type: "string" },
      operator: { type: "string" },
      "history-authorized": { type: "string" },
      "allow-reserved": { type: "string" },
    },
    strict: true,
  });
  if (!values.inbox || !values.workspace || !values.member || !values.reason)
    refuse("--inbox, --workspace, --member and --reason are required");
  const access = MAILBOX_ACCESS.find((level) => level === values.access);
  if (!access) refuse("--access must be read or reply");
  return {
    inboxId: values.inbox,
    workspaceId: values.workspace,
    memberUserId: values.member,
    memberAccess: access,
    reason: values.reason,
    historyAuthorized: values["history-authorized"] ?? null,
    allowReserved: values["allow-reserved"] ?? null,
    operatorUserId: values.operator ?? null,
  };
}

/** An operator waits longer than a reader does. */
export const OPERATOR: Patience = { waitSeconds: 5 };

/** An operator's call to Resend: one that found no slot is a refusal. */
export async function orRefuseBusy<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (isMailboxResendFailure(error, "busy"))
      refuse("The Mailbox Resend window stayed full or Redis did not answer");
    throw error;
  }
}

/** An address's local part without case, plus tag or separators, so `c.uso+x` reads as `cuso`. */
function bareLocalPart(address: string): string {
  return address
    .slice(0, address.lastIndexOf("@"))
    .toLowerCase()
    .replace(/\+.*$/, "")
    .replace(/[^a-z0-9]/g, "");
}

function isCusoAddress(address: string, env: RegistrationEnv): boolean {
  const bare = bareLocalPart(address);
  return bare === "cuso" || bare === bareLocalPart(env.CUSO_EMAIL_FROM ?? "");
}

export function requireRegistrationEnv(env: RegistrationEnv) {
  const { MAILBOX_DOMAIN, CUSO_EMAIL_INBOX_ID, CUSO_EMAIL_FROM } = env;
  if (!MAILBOX_DOMAIN || !CUSO_EMAIL_INBOX_ID || !CUSO_EMAIL_FROM)
    refuse(
      "MAILBOX_DOMAIN, CUSO_EMAIL_INBOX_ID and CUSO_EMAIL_FROM must all be set",
    );
  return { domain: MAILBOX_DOMAIN, cusoInboxId: CUSO_EMAIL_INBOX_ID };
}

/**
 * The inboxes an operator may pick: on MAILBOX_DOMAIN, not Cuso's and not
 * mapped. Only a picker; `planMailboxRegistration` checks the pick.
 */
export async function listConnectableInboxes(env: RegistrationEnv) {
  const { domain, cusoInboxId } = requireRegistrationEnv(env);
  const inboxes: { id: string; address: string; name: string }[] = [];
  let after: string | undefined;
  do {
    const page = await orRefuseBusy(
      listInboxes({ limit: 100, after }, OPERATOR),
    );
    for (const inbox of page.data) {
      const address = inbox.email_address.trim().toLowerCase();
      if (
        address.endsWith(`@${domain}`) &&
        inbox.id.toLowerCase() !== cusoInboxId.toLowerCase() &&
        !isCusoAddress(address, env)
      )
        inboxes.push({
          id: inbox.id,
          address,
          name: inboxDisplayName(inbox),
        });
    }
    after = page.has_more ? page.data.at(-1)?.id : undefined;
  } while (after);

  const mapped = await prisma.mailbox.findMany({
    where: {
      OR: [
        { resendInboxId: { in: inboxes.map(({ id }) => id) } },
        { address: { in: inboxes.map(({ address }) => address) } },
      ],
    },
    select: { resendInboxId: true, address: true },
  });
  const taken = new Set(mapped.flatMap((m) => [m.resendInboxId, m.address]));
  return inboxes
    .filter(({ id, address }) => !taken.has(id) && !taken.has(address))
    .toSorted((a, b) => a.address.localeCompare(b.address));
}

/**
 * A connected inbox tells an operator nothing of its mail. `claimId` is the
 * PROVISIONING Mailbox that Core made the inbox for, which holds the address.
 */
async function refuseMapped(
  inboxId: string,
  address: string,
  claimId?: string,
) {
  const taken = await prisma.mailbox.findFirst({
    where: {
      OR: [{ resendInboxId: inboxId }, { address }],
      ...(claimId && { id: { not: claimId } }),
    },
    select: { id: true },
  });
  if (taken)
    refuse(`The inbox or address is already mapped (Mailbox ${taken.id})`);
}

/**
 * Refuses an address no Mailbox may have, and a reserved one without a stated
 * reason. Takes the address as it was given, not lower-cased. Answers whether
 * it is reserved.
 */
export function checkMailboxAddress(
  address: string,
  allowReserved: string | null,
  env: RegistrationEnv,
): boolean {
  // Unicode look-alikes of a refused name cannot be listed, so none pass.
  // Before any lower-casing, which turns the Kelvin sign into a plain k.
  if (!/^[\x21-\x7e]+$/.test(address))
    refuse("The inbox's address is not plain ASCII");
  const at = address.lastIndexOf("@");
  if (at < 1 || address.slice(at + 1).toLowerCase() !== env.MAILBOX_DOMAIN)
    refuse("The inbox's address is not on MAILBOX_DOMAIN");
  if (isCusoAddress(address, env)) refuse("That is Cuso's address");
  const bare = bareLocalPart(address);
  const isReserved = [...RESERVED_MAILBOX_LOCAL_PARTS].some(
    (name) => bareLocalPart(`${name}@`) === bare,
  );
  if (isReserved && !allowReserved?.trim())
    refuse(
      'The inbox\'s address is reserved; pass --allow-reserved "<reason>" to register it anyway',
      CORE_API_ERROR_KINDS.MAILBOX_RESERVED_REASON_REQUIRED,
    );
  return isReserved;
}

/**
 * Resend's own answer for the inbox, checked: address, that no other Mailbox
 * has it, forwarding, agent settings and whether it already holds mail.
 */
export async function inspectInbox(
  input: Pick<
    MailboxRegistrationInput,
    "inboxId" | "historyAuthorized" | "allowReserved"
  >,
  env: RegistrationEnv,
  claimId?: string,
) {
  if (input.inboxId.toLowerCase() === env.CUSO_EMAIL_INBOX_ID?.toLowerCase())
    refuse("That is Cuso's inbox");
  const inbox = await orRefuseBusy(getInbox(input.inboxId, OPERATOR));
  if (inbox.id !== input.inboxId) refuse("Resend answered with another inbox");
  const address = inbox.email_address.trim().toLowerCase();
  await refuseMapped(input.inboxId, address, claimId);
  const isReserved = checkMailboxAddress(
    inbox.email_address.trim(),
    input.allowReserved,
    env,
  );
  // resend@6.40.1 types neither field. Live reads: a normal inbox answers
  // `receiving_address: null` and no `forwarding`; a forwarding inbox has a
  // generated receiving address. Only that null proves forwarding is off.
  const { receiving_address: receivingAddress, forwarding } = inbox as {
    receiving_address?: unknown;
    forwarding?: unknown;
  };
  if (
    receivingAddress !== null ||
    (forwarding !== undefined && forwarding !== false)
  )
    refuse(
      "Resend did not confirm that the inbox's forwarding is off; turn it off in Resend",
    );
  const agent = await orRefuseBusy(getInboxAgent(input.inboxId, OPERATOR));
  if (agent.instructions?.trim() || agent.tone || agent.actions.length > 0)
    refuse("The inbox has agent settings; clear them in Resend");
  const threads = await orRefuseBusy(
    listInboxThreads(
      {
        inboxId: input.inboxId,
        limit: 1,
        // Every folder: without this Resend lists only `inbox`.
        folders: ["inbox", "archive", "spam", "trash", "sent"],
      },
      OPERATOR,
    ),
  );
  // Again: it may have been connected while the calls above waited on Resend.
  await refuseMapped(input.inboxId, address, claimId);
  const hasHistory = threads.data.length > 0;
  if (hasHistory && !input.historyAuthorized?.trim())
    refuse(
      'The inbox already holds mail; pass --history-authorized "<reason>" to show it to this team',
      CORE_API_ERROR_KINDS.MAILBOX_HISTORY_REASON_REQUIRED,
    );
  return {
    address,
    displayName: inboxDisplayName(inbox) || address.split("@")[0],
    hasHistory,
    isReserved,
  };
}

/**
 * Every check of an operator registration (spec T6a), before anything is
 * written: the env, Resend's own answer for the inbox, and Core's rows.
 */
export async function planMailboxRegistration(
  input: MailboxRegistrationInput,
  env: RegistrationEnv,
): Promise<MailboxRegistrationPlan> {
  requireRegistrationEnv(env);
  if (!input.reason.trim()) refuse("--reason is required");
  if (!MAILBOX_ACCESS.includes(input.memberAccess))
    refuse("--access must be read or reply");

  const { address, displayName, hasHistory, isReserved } = await inspectInbox(
    input,
    env,
  );

  const workspace = await prisma.workspace.findUnique({
    where: { id: input.workspaceId },
    select: {
      organizationId: true,
      organization: { select: { name: true, slug: true } },
      _count: {
        select: {
          mailboxes: { where: { state: { not: MAILBOX_STATE.CLOSED } } },
        },
      },
    },
  });
  if (!workspace) refuse("No such Workspace");
  if (!workspace.organizationId || !workspace.organization)
    refuse("A personal workspace has no Mailboxes");
  if (workspace._count.mailboxes >= MAILBOXES_PER_WORKSPACE)
    refuse("The Workspace is at its Mailbox cap");

  const member = await prisma.user.findUnique({
    where: { id: input.memberUserId },
    select: {
      name: true,
      email: true,
      emailVerified: true,
      members: {
        where: { organizationId: workspace.organizationId },
        select: { id: true },
      },
    },
  });
  if (!member?.emailVerified || member.members.length === 0)
    refuse(
      "The first roster member must be a verified member of the Organization",
    );

  return {
    input,
    address,
    displayName,
    organizationName: workspace.organization.name,
    organizationSlug: workspace.organization.slug ?? "",
    memberName: member.name,
    memberEmail: member.email,
    hasHistory,
    isReserved,
  };
}

/** What the operator confirms before anything is written. */
export function registrationSummary(plan: MailboxRegistrationPlan): string {
  return (
    `Register ${plan.address} ("${plan.displayName}") for ${plan.organizationName} (${plan.organizationSlug})` +
    ` with ${plan.input.memberUserId} (${plan.input.memberAccess})` +
    (plan.hasHistory ? ", showing the inbox's earlier mail" : "") +
    ". Resend reports forwarding off and no agent settings." +
    (plan.isReserved
      ? `\nRESERVED address, allowed because: ${plan.input.allowReserved?.trim()}`
      : "")
  );
}

/**
 * Inserts a Mailbox with its first roster member, after rechecking the cap
 * and the verified Member row under locks held through the insert.
 * `mayStillWrite` runs last before the insert, after every wait and with the
 * operator's User row locked, and throws to write nothing.
 */
export async function insertMailbox(
  input: Pick<
    MailboxRegistrationInput,
    "workspaceId" | "memberUserId" | "memberAccess" | "operatorUserId"
  > & {
    /** The first member's email the operator confirmed, if they did. */
    memberEmail?: string;
  },
  row: Pick<
    Prisma.MailboxUncheckedCreateInput,
    "address" | "displayName" | "resendInboxId" | "registrationReason"
  > & { state: "PROVISIONING" | "ACTIVE" },
  mayStillWrite?: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<string> {
  const write = retriedTransaction(async (tx) => {
    // Users first, in account deletion's order, as every roster write does.
    // Held until commit: an account that loses its verified email waits.
    const userIds = [input.memberUserId, input.operatorUserId].filter(Boolean);
    const users = await tx.$queryRaw<
      { id: string; email: string; emailVerified: boolean }[]
    >`
      SELECT "id", "email", "emailVerified" FROM ${sharedTable("user")}
      WHERE "id" = ANY(${userIds}::text[])
      ORDER BY "id"
      FOR SHARE
    `;
    // Locks the Workspace row against a second registration.
    await tx.$executeRaw`SELECT id FROM ${sharedTable("workspace")} WHERE id = ${input.workspaceId}::uuid FOR UPDATE`;
    const workspace = await tx.workspace.findUniqueOrThrow({
      where: { id: input.workspaceId },
      select: { organizationId: true },
    });
    const count = await tx.mailbox.count({
      where: {
        workspaceId: input.workspaceId,
        state: { not: MAILBOX_STATE.CLOSED },
      },
    });
    if (count >= MAILBOXES_PER_WORKSPACE)
      refuse("The Workspace is at its Mailbox cap");
    // Held too: an exit's Member delete waits, and its trigger then removes
    // the roster row this inserts (spec T7).
    const members = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM ${sharedTable("member")}
      WHERE "userId" = ${input.memberUserId}
        AND "organizationId" = ${workspace.organizationId ?? ""}
      FOR SHARE
    `;
    const member = users.find(({ id }) => id === input.memberUserId);
    if (!member?.emailVerified || members.length === 0)
      refuse(
        "The first roster member is no longer a verified member of the Organization",
      );
    if (input.memberEmail !== undefined && member.email !== input.memberEmail)
      refuse("The first roster member's email changed; check the inbox again");
    await mayStillWrite?.(tx);
    const mailbox = await tx.mailbox.create({
      data: {
        ...row,
        workspaceId: input.workspaceId,
        createdByUserId: input.operatorUserId,
        members: {
          create: {
            userId: input.memberUserId,
            access: input.memberAccess,
            addedByUserId: input.operatorUserId,
          },
        },
      },
      select: { id: true },
    });
    return mailbox.id;
  }, "The write kept colliding with another change. Try again.");
  return write.catch((error: unknown) => {
    // Another operator connected the inbox or address since the plan.
    if (isPrismaUniqueViolation(error))
      refuse("The inbox or address is already mapped");
    throw error;
  });
}

/**
 * Writes a checked plan: the ACTIVE Mailbox with its reason and the first
 * roster member, who must still have the email that was confirmed. Asks
 * Resend again first, since the inbox may have changed while the operator
 * confirmed.
 */
export async function registerMailbox(
  plan: MailboxRegistrationPlan,
  env: RegistrationEnv,
  mayStillWrite?: (tx: Prisma.TransactionClient) => Promise<unknown>,
): Promise<{ mailboxId: string }> {
  const { input } = plan;
  const now = await inspectInbox(input, env);
  if (now.address !== plan.address)
    refuse("The inbox's address changed in Resend; check it again");
  if (now.hasHistory !== plan.hasHistory)
    refuse("The inbox received mail since the check; check it again");
  const registrationReason = [
    input.reason.trim(),
    plan.hasHistory && input.historyAuthorized
      ? `History authorized: ${input.historyAuthorized.trim()}`
      : null,
    plan.isReserved && input.allowReserved
      ? `Reserved address allowed: ${input.allowReserved.trim()}`
      : null,
  ]
    .filter(Boolean)
    .join("\n");
  const mailboxId = await insertMailbox(
    { ...input, memberEmail: plan.memberEmail },
    {
      address: plan.address,
      displayName: plan.displayName,
      resendInboxId: input.inboxId,
      state: MAILBOX_STATE.ACTIVE,
      registrationReason,
    },
    mayStillWrite,
  );
  // Ids only (spec T16).
  createCoreLogger({
    operation: "mailbox_register",
    mailboxId,
    workspaceId: input.workspaceId,
    memberUserId: input.memberUserId,
    operatorUserId: input.operatorUserId,
  }).emit();
  return { mailboxId };
}
