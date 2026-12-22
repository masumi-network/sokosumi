import type { z } from "@hono/zod-openapi";
import type { Prisma } from "@sokosumi/database";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { createMiddleware } from "hono/factory";

import { getEnv } from "@/config/env";
import { emailMatchesAllowlist } from "@/helpers/email-allowlist";
import {
  forbidden,
  notFound,
  unauthorized,
  unprocessableEntity,
} from "@/helpers/error";
import { openCmoShareToken, signCmoShareToken } from "@/lib/cmo-share-token";
import prisma from "@/lib/db/prisma";
import type { EnvVariables } from "@/lib/hono";
import { mailboxGate } from "@/lib/mailbox/config";
import {
  hasAdminRole,
  requireInteractiveAdminAuthContext,
  type UserAuthenticationContext,
} from "@/middleware/auth";
import { isActiveUser } from "@/middleware/auth-active-user";
import { noStore } from "@/routes/v1/mailboxes/context";
import type { adminMailboxCheckBodySchema } from "@/schemas/mailbox.schema";
import {
  MailboxRegistrationRefused,
  planMailboxRegistration,
} from "@/services/mailbox-register.service";

/**
 * The admin's session and account as the database holds them now. The auth
 * context may come from a session cache up to five minutes old (ADR 0069).
 * An operator needs a verified email on MAILBOX_ALLOWLIST like everyone else:
 * spec T12 asks it of every Mailbox route and makes no exception for admins.
 */
async function requireLiveOperator(
  db: Pick<Prisma.TransactionClient, "session">,
  { sessionId, userId }: UserAuthenticationContext,
) {
  const session = sessionId
    ? await db.session.findFirst({
        where: {
          id: sessionId,
          userId,
          impersonatedBy: null,
          expiresAt: { gt: new Date() },
        },
        select: {
          user: {
            select: {
              role: true,
              email: true,
              emailVerified: true,
              banned: true,
              banExpires: true,
            },
          },
        },
      })
    : null;
  if (!isActiveUser(session?.user))
    throw unauthorized("Invalid, expired or missing session");
  const { role, email, emailVerified } = session.user;
  if (!hasAdminRole(role)) throw forbidden("Admin access required");
  const gate = mailboxGate(getEnv());
  if (!gate || !emailVerified || !emailMatchesAllowlist(email, gate.allowlist))
    throw notFound("Not Found");
}

/**
 * Who may connect or disconnect an inbox: a platform admin at the keyboard, as themselves,
 * for whom Mailboxes are switched on; 404 otherwise. A middleware, so it
 * answers before the body is validated.
 */
export const requireMailboxOperator = createMiddleware<EnvVariables>(
  async (c, next) => {
    noStore(c);
    const admin = requireInteractiveAdminAuthContext(c.var.authContext);
    if (admin.impersonatedBy)
      throw forbidden(
        "Mailboxes cannot be connected or disconnected while impersonating",
      );
    if (!mailboxGate(getEnv())) throw notFound("Not Found");
    await requireLiveOperator(prisma, admin);
    await next();
  },
);

/**
 * The same check inside the write, whose transaction already holds the
 * admin's User row; the session row stays locked until commit too.
 */
export function recheckOperator(admin: UserAuthenticationContext) {
  return async (tx: Prisma.TransactionClient) => {
    await tx.$executeRaw`SELECT "id" FROM ${sharedTable("session")} WHERE "id" = ${admin.sessionId} FOR SHARE`;
    await requireLiveOperator(tx, admin);
  };
}

/** Answers a refused registration as 422 with its reason. */
export async function refusalAs422<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof MailboxRegistrationRefused)
      throw unprocessableEntity(error.message, { kind: error.kind });
    throw error;
  }
}

/** Every check of the operator script, for the Organization's workspace. */
export async function planForOperator(
  body: z.infer<typeof adminMailboxCheckBodySchema>,
  operatorUserId: string,
) {
  const workspace = await prisma.workspace.findUnique({
    where: { organizationId: body.organizationId },
    select: { id: true },
  });
  if (!workspace) throw new MailboxRegistrationRefused("No such Workspace");
  const plan = await planMailboxRegistration(
    {
      inboxId: body.inboxId,
      workspaceId: workspace.id,
      memberUserId: body.memberUserId,
      memberAccess: body.memberAccess,
      reason: body.reason,
      allowReserved: body.allowReserved ?? null,
      historyAuthorized: body.historyAuthorized ?? null,
      operatorUserId,
    },
    getEnv(),
  );
  return {
    ...plan,
    /** The plan refuses an unverified member, so only the allowlist is left. */
    memberCanOpen: emailMatchesAllowlist(
      plan.memberEmail,
      mailboxGate(getEnv())?.allowlist ?? [],
    ),
  };
}

type OperatorPlan = Awaited<ReturnType<typeof planForOperator>>;

const CONFIRMATION_PURPOSE = "mailbox-connect";
const CONFIRMATION_TTL_MS = 10 * 60_000;

/** Signs everything the check found, so that connect writes nothing else. */
export function signConfirmation(plan: OperatorPlan): string {
  return signCmoShareToken(CONFIRMATION_PURPOSE, {
    expiresAt: Date.now() + CONFIRMATION_TTL_MS,
    plan,
  });
}

/** Refuses a plan that is not, field for field, the one that was checked. */
export function requireConfirmed(plan: OperatorPlan, confirmation: string) {
  const signed = openCmoShareToken(CONFIRMATION_PURPOSE, confirmation) as {
    expiresAt: number;
    plan: OperatorPlan;
  } | null;
  if (
    !signed ||
    signed.expiresAt <= Date.now() ||
    JSON.stringify(signed.plan) !== JSON.stringify(plan)
  )
    throw new MailboxRegistrationRefused(
      "The details differ from the last check, or it is over ten minutes old; check the inbox again",
    );
}
