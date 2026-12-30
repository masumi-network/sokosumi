"use server";

import type {
  OrganizationSubscriptionSeats,
  OrganizationSubscriptionSeatsPreview,
} from "@sokosumi/core-client";
import type { PaidSubscriptionPlanName } from "@sokosumi/utils";
import { err, ok } from "neverthrow";
import * as z from "zod";
import { invalidatePrivateSidebarChrome } from "@/app/components/private-sidebar-cache";
import {
  type ActionResultDto,
  toActionResult,
} from "@/lib/actions/action-result";
import type { ActionError } from "@/lib/actions/errors/action-error";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { toSubscriptionSeatsActionError } from "@/lib/actions/subscription/map-core-subscription-seats-error";
import type { SubscriptionChangeResult } from "@/lib/auth/subscription.server";
import {
  upgradeOrganizationSubscriptionServer,
  upgradePersonalSubscriptionServer,
} from "@/lib/auth/subscription.server";
import { coreClient } from "@/lib/clients/core.client";
import {
  type AuthenticatedRequest,
  withSession,
} from "@/middleware/auth-middleware";

export async function upgradePersonalSubscription({
  plan,
  returnPath,
}: {
  plan: PaidSubscriptionPlanName;
  returnPath?: string;
}): Promise<ActionResultDto<SubscriptionChangeResult, ActionError>> {
  return upgradePersonalSubscriptionServer({ plan, returnPath });
}

export async function upgradeOrganizationSubscription({
  organizationId,
  plan,
  returnPath,
  seats,
}: {
  organizationId: string;
  plan: PaidSubscriptionPlanName;
  returnPath: string;
  seats: number;
}): Promise<ActionResultDto<SubscriptionChangeResult, ActionError>> {
  return upgradeOrganizationSubscriptionServer({
    organizationId,
    plan,
    returnPath,
    seats,
  });
}

const organizationSubscriptionSeatsActionSchema = z.object({
  organizationId: z.string().min(1),
  seats: z.number().int().min(1),
});

interface OrganizationSubscriptionSeatsActionParameters
  extends AuthenticatedRequest {
  organizationId: string;
  seats: number;
}

const updateOrganizationSubscriptionSeatsActionSchema =
  organizationSubscriptionSeatsActionSchema.extend({
    // Missing from a tab opened before web sent it. Core then decides.
    expectedCurrentSeats: z.number().int().min(1).optional(),
  });

interface UpdateOrganizationSubscriptionSeatsActionParameters
  extends OrganizationSubscriptionSeatsActionParameters {
  /** The purchased seat count shown when `seats` was chosen. */
  expectedCurrentSeats?: number;
}

export const previewOrganizationSubscriptionSeats = withSession<
  OrganizationSubscriptionSeatsActionParameters,
  ActionResultDto<OrganizationSubscriptionSeatsPreview, ActionError>
>(async ({ organizationId, seats }) => {
  const parsed = organizationSubscriptionSeatsActionSchema.safeParse({
    organizationId,
    seats,
  });
  if (!parsed.success) {
    return toActionResult(
      err({
        code: CommonErrorCode.BAD_INPUT,
      }),
    );
  }

  try {
    const { data } = await coreClient.getOrganizationSubscriptionSeatsPreview(
      parsed.data.organizationId,
      parsed.data.seats,
    );

    return toActionResult(ok(data));
  } catch (error) {
    return toActionResult(err(toSubscriptionSeatsActionError(error)));
  }
});

export const updateOrganizationSubscriptionSeats = withSession<
  UpdateOrganizationSubscriptionSeatsActionParameters,
  ActionResultDto<OrganizationSubscriptionSeats, ActionError>
>(async ({ expectedCurrentSeats, organizationId, seats, session }) => {
  const parsed = updateOrganizationSubscriptionSeatsActionSchema.safeParse({
    expectedCurrentSeats,
    organizationId,
    seats,
  });
  if (!parsed.success) {
    return toActionResult(
      err({
        code: CommonErrorCode.BAD_INPUT,
      }),
    );
  }

  try {
    const { data } = await coreClient.updateOrganizationSubscriptionSeats(
      parsed.data.organizationId,
      parsed.data.seats,
      parsed.data.expectedCurrentSeats,
    );

    invalidatePrivateSidebarChrome({
      userId: session.user.id,
      organizationId: parsed.data.organizationId,
    });

    return toActionResult(ok(data));
  } catch (error) {
    return toActionResult(err(toSubscriptionSeatsActionError(error)));
  }
});
