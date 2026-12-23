"use server";

import type {
  AdminMailboxCheck,
  AdminMailboxCheckBody,
  AdminMailboxClosed,
  AdminMailboxConnectBody,
  AdminMailboxCreateBody,
  AdminMailboxCreated,
} from "@sokosumi/core-client";
import { err, ok } from "neverthrow";
import { refresh } from "next/cache";
import { unstable_rethrow } from "next/navigation";

import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { assertAdminSession } from "@/lib/auth/admin-access";
import { isAdminAccessRequiredError } from "@/lib/auth/errors";
import { toCoreApiActionError } from "@/lib/clients/core.client";
import { adminMailboxService } from "@/lib/services/admin-mailbox.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

function toActionError(error: unknown): ActionError {
  unstable_rethrow(error);
  return isAdminAccessRequiredError(error)
    ? { code: CommonErrorCode.UNAUTHORIZED, message: error.message }
    : toCoreApiActionError(error);
}

/** Core validates the body and accepts only an admin's own browser session. */
export const checkAdminMailboxAction = withSession<
  AuthenticatedRequest & { body: AdminMailboxCheckBody },
  ActionResultDto<AdminMailboxCheck, ActionError>
>(async ({ session, body }) => {
  try {
    assertAdminSession(session);
    return toActionResult(ok(await adminMailboxService.check(body)));
  } catch (error) {
    return toActionResult(err(toActionError(error)));
  }
});

export const connectAdminMailboxAction = withSession<
  AuthenticatedRequest & { body: AdminMailboxConnectBody },
  ActionResultDto<null, ActionError>
>(async ({ session, body }) => {
  try {
    assertAdminSession(session);
    await adminMailboxService.connect(body);
    // The page reads the inboxes again, without the connected one.
    refresh();
    return toActionResult(ok(null));
  } catch (error) {
    return toActionResult(err(toActionError(error)));
  }
});

export const createAdminMailboxAction = withSession<
  AuthenticatedRequest & { body: AdminMailboxCreateBody },
  ActionResultDto<AdminMailboxCreated, ActionError>
>(async ({ session, body }) => {
  try {
    assertAdminSession(session);
    const mailbox = await adminMailboxService.create(body);
    // The page lists the new Mailbox.
    refresh();
    return toActionResult(ok(mailbox));
  } catch (error) {
    return toActionResult(err(toActionError(error)));
  }
});

export const disconnectAdminMailboxAction = withSession<
  AuthenticatedRequest & { id: string; reason: string },
  ActionResultDto<null, ActionError>
>(async ({ session, id, reason }) => {
  try {
    assertAdminSession(session);
    await adminMailboxService.disconnect(id, reason);
    // The page reads both lists again: the inbox may be connected anew.
    refresh();
    return toActionResult(ok(null));
  } catch (error) {
    return toActionResult(err(toActionError(error)));
  }
});

export const closeAdminMailboxAction = withSession<
  AuthenticatedRequest & { id: string; reason: string },
  ActionResultDto<AdminMailboxClosed, ActionError>
>(async ({ session, id, reason }) => {
  try {
    assertAdminSession(session);
    const result = await adminMailboxService.close(id, reason);
    // The Mailbox leaves the list, or shows that its closing did not finish.
    refresh();
    return toActionResult(ok(result));
  } catch (error) {
    return toActionResult(err(toActionError(error)));
  }
});
