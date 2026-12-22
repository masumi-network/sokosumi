import type { z } from "@hono/zod-openapi";
import type { Context } from "hono";

import { getEnv } from "@/config/env";
import { forbidden, notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import type { EnvVariables } from "@/lib/hono";
import { mailboxGate } from "@/lib/mailbox/config";
import { requireInteractiveAdminAuthContext } from "@/middleware/auth";
import { noStore } from "@/routes/v1/mailboxes/context";
import type { adminMailboxCheckBodySchema } from "@/schemas/mailbox.schema";
import {
  MailboxRegistrationRefused,
  planMailboxRegistration,
} from "@/services/mailbox-register.service";

/**
 * Who may connect an inbox: a platform admin at the keyboard, as themselves.
 * With the Mailbox gate closed the routes answer 404.
 */
export function requireMailboxOperator(c: Context<EnvVariables>) {
  noStore(c);
  const admin = requireInteractiveAdminAuthContext(c.var.authContext);
  if (admin.impersonatedBy)
    throw forbidden("Mailboxes cannot be connected while impersonating");
  if (!mailboxGate(getEnv())) throw notFound("Not Found");
  return admin;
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
  return planMailboxRegistration(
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
}
