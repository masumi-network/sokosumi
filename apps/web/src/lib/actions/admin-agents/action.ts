"use server";

import type { PatchAdminAgentMetadataOverrideBody } from "@sokosumi/core-client";
import { err, ok } from "neverthrow";
import { updateTag } from "next/cache";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { AGENTS_CACHE_TAG } from "@/lib/agents/mainnet-catalog";
import { assertAdminSession } from "@/lib/auth/admin-access";
import { isAdminAccessRequiredError } from "@/lib/auth/errors";
import {
  type AdminAgentListPage,
  adminAgentService,
  type ListAdminAgentsParams,
} from "@/lib/services/admin-agent.service";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

function mapError(error: unknown): ActionError {
  if (isAdminAccessRequiredError(error)) {
    return {
      code: CommonErrorCode.UNAUTHORIZED,
      message: error.message,
    };
  }

  return {
    code: CommonErrorCode.INTERNAL_SERVER_ERROR,
    message:
      error instanceof Error ? error.message : "Admin agent action failed",
  };
}

interface ListAdminAgentsRequest
  extends AuthenticatedRequest,
    ListAdminAgentsParams {}

export const listAdminAgentsAction = withSession<
  ListAdminAgentsRequest,
  ActionResultDto<AdminAgentListPage, ActionError>
>(async ({ session, q, cursor, limit, status, sortBy, sortOrder }) => {
  try {
    assertAdminSession(session);
    return toActionResult(
      ok(
        await adminAgentService.listAgents({
          q,
          cursor,
          limit,
          status,
          sortBy,
          sortOrder,
        }),
      ),
    );
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});

interface PatchAdminAgentMetadataOverrideRequest extends AuthenticatedRequest {
  agentId: string;
  body: PatchAdminAgentMetadataOverrideBody;
}

export const patchAdminAgentMetadataOverrideAction = withSession<
  PatchAdminAgentMetadataOverrideRequest,
  ActionResultDto<
    Awaited<ReturnType<typeof adminAgentService.patchMetadataOverride>>,
    ActionError
  >
>(async ({ session, agentId, body }) => {
  try {
    assertAdminSession(session);
    const detail = await adminAgentService.patchMetadataOverride(agentId, body);
    updateTag(AGENTS_CACHE_TAG);
    return toActionResult(ok(detail));
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});

interface DeleteAdminAgentMetadataOverrideRequest extends AuthenticatedRequest {
  agentId: string;
}

export const deleteAdminAgentMetadataOverrideAction = withSession<
  DeleteAdminAgentMetadataOverrideRequest,
  ActionResultDto<
    Awaited<ReturnType<typeof adminAgentService.deleteMetadataOverride>>,
    ActionError
  >
>(async ({ session, agentId }) => {
  try {
    assertAdminSession(session);
    const detail = await adminAgentService.deleteMetadataOverride(agentId);
    updateTag(AGENTS_CACHE_TAG);
    return toActionResult(ok(detail));
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});

interface SetAdminAgentShownRequest extends AuthenticatedRequest {
  agentId: string;
  isShown: boolean;
}

export const setAdminAgentShownAction = withSession<
  SetAdminAgentShownRequest,
  ActionResultDto<
    Awaited<ReturnType<typeof adminAgentService.setShown>>,
    ActionError
  >
>(async ({ session, agentId, isShown }) => {
  try {
    assertAdminSession(session);
    const detail = await adminAgentService.setShown(agentId, isShown);
    updateTag(AGENTS_CACHE_TAG);
    return toActionResult(ok(detail));
  } catch (error) {
    return toActionResult(err(mapError(error)));
  }
});
