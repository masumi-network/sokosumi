import * as Sentry from "@sentry/node";
import { ensureInitialLocalFreeSubscriptionPeriod } from "@sokosumi/database/helpers";
import { workspaceRepository } from "@sokosumi/database/repositories";
import {
  betterAuthOrganizationAdditionalFields,
  getEmailLocale,
} from "@sokosumi/utils";
import { waitUntil } from "@vercel/functions";
import { APIError } from "better-auth/api";
import { organization } from "better-auth/plugins";
import { HTTPException } from "hono/http-exception";
import { stripeClient } from "@/clients/stripe.client";
import { LIMITS, TIME } from "@/config/constants";
import { getWebAppBaseUrl } from "@/config/env";
import { sendEmailInBackground } from "@/helpers/background-email";
import { deliverOrganizationCalendarInvalidationsNow } from "@/helpers/calendar-invalidation";
import { upgradeGuestChatRoomMembershipsToMember } from "@/helpers/chat-room-guest-upgrade";
import {
  listOrganizationExitChatRoomIdsForAbly,
  publishOrganizationExitChatRevocation,
} from "@/helpers/chat-room-organization-exit";
import {
  evaluateOrganizationDeletion,
  throwIfOrganizationDeletionBlocked,
} from "@/helpers/deletion-evaluate";
import {
  applyDesignMdMetadataGuardToOrganizationCreate,
  applyDesignMdMetadataGuardToOrganizationUpdate,
} from "@/helpers/design-md-metadata-auth";
import { prepareOrganizationForDeletion } from "@/helpers/organization-deletion";
import { deleteStripeCustomerBestEffort } from "@/helpers/stripe-customer-delete";
import { grantLocalFreePeriods } from "@/lib/credits/grant";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { runAsBackgroundWork } from "@/lib/evlog";
import { revokeOrganizationCusoSubscriptions } from "@/services/polar-subscription-end.service";
import { disconnectLeaverSokoBotIntegrationsBestEffort } from "@/services/soko-bot-integration-leaver.service";

async function ensureWorkspaceForCreatedOrganization(organization: {
  id: string;
  name: string;
}): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await workspaceRepository.upsertOrganizationWorkspace({
        organizationId: organization.id,
        tx,
      });
    });
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        context: "workspace_organization_creation",
      },
      extra: {
        organizationId: organization.id,
        organizationName: organization.name,
      },
    });
  }
}

/**
 * Only the first organization a person creates gets the free plan's credits.
 * Stored before anything seeds the plan, so a failed seed, a late webhook or a
 * later deletion cannot move them to another organization.
 */
async function recordFreeCreditsEligibility(
  organization: { id: string; name: string },
  creatorId: string,
): Promise<void> {
  try {
    // One statement, so one of two creations at once gets the row; the same
    // organization matches again.
    const { count } = await prisma.user.updateMany({
      where: {
        id: creatorId,
        OR: [
          { firstOrganizationId: null },
          { firstOrganizationId: organization.id },
        ],
      },
      data: { firstOrganizationId: organization.id },
    });
    if (count === 0) {
      await prisma.organization.update({
        where: { id: organization.id },
        data: { freeCreditsEligible: false },
      });
    }
  } catch (error) {
    // Fail soft: the organization exists already and keeps the default, credits.
    Sentry.captureException(error, {
      tags: { context: "organization_free_credits_eligibility" },
      extra: {
        organizationId: organization.id,
        organizationName: organization.name,
      },
    });
  }
}

/**
 * Seeds the local free subscription (and its member credit grants) the moment
 * an organization exists. Waiting for Stripe's customer.created webhook would
 * leave a freshly created organization with no credits, rejecting invitation
 * accepts ("An active organization subscription is required") until the
 * round-trip completed — a race the create-organization wizard would hit every
 * time because it invites members seconds after creation. The webhook re-runs
 * the same idempotent ensure later, finding this period and creating nothing.
 */
async function ensureFreeSubscriptionForCreatedOrganization(organization: {
  id: string;
  name: string;
  createdAt: Date;
}): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      await ensureInitialLocalFreeSubscriptionPeriod(
        {
          createdAt: organization.createdAt,
          // The free plan's credits are Mainnet's.
          grantCredits: grantLocalFreePeriods(
            createNetworkScope("mainnet"),
            tx,
          ),
          kind: "organization",
          organizationId: organization.id,
          stripeCustomerId: null,
        },
        tx,
      );
    });
  } catch (error) {
    // Fail soft: the customer.created webhook still seeds it as a fallback.
    Sentry.captureException(error, {
      tags: {
        context: "organization_free_subscription_seed",
      },
      extra: {
        organizationId: organization.id,
        organizationName: organization.name,
      },
    });
  }
}

export function createAuthOrganizationPlugin() {
  const webAppBaseUrl = getWebAppBaseUrl();

  return organization({
    organizationHooks: {
      beforeCreateOrganization: async ({ organization }) => {
        return {
          data: applyDesignMdMetadataGuardToOrganizationCreate(
            organization as Record<string, unknown>,
          ),
        };
      },
      afterCreateOrganization: async ({ organization, user }) => {
        await recordFreeCreditsEligibility(organization, user.id);
        await ensureWorkspaceForCreatedOrganization(organization);
        await ensureFreeSubscriptionForCreatedOrganization(organization);
        waitUntil(
          stripeClient
            .createOrganizationCustomer({
              organizationId: organization.id,
              slug: organization.slug,
              name: organization.name,
            })
            .catch((error) => {
              Sentry.captureException(error, {
                tags: {
                  context: "stripe_organization_customer_creation",
                },
                extra: {
                  organizationId: organization.id,
                  organizationName: organization.name,
                  organizationSlug: organization.slug,
                },
              });
            }),
        );
      },
      beforeUpdateOrganization: async ({ organization, member }) => {
        return {
          data: await applyDesignMdMetadataGuardToOrganizationUpdate(
            organization as Record<string, unknown>,
            member.organizationId,
          ),
        };
      },
      afterAcceptInvitation: async ({ organization, user }) => {
        await upgradeGuestChatRoomMembershipsToMember(user.id, organization.id);
      },
      afterAddMember: async ({ organization, user }) => {
        await upgradeGuestChatRoomMembershipsToMember(user.id, organization.id);
      },
      // BA leaveOrganization has no remove-member hooks — durable hard-leave
      // for leave (and for remove) is the member-delete DB trigger. For
      // remove-member only: snapshot room IDs on the member object BA passes
      // to both hooks (no module Map), then Ably-revoke after Member is gone.
      beforeRemoveMember: async ({ organization, user, member }) => {
        const roomIds = await listOrganizationExitChatRoomIdsForAbly(
          user.id,
          organization.id,
        );
        // BA reuses the same member object for afterRemoveMember.
        (
          member as { organizationExitChatRoomIds?: string[] }
        ).organizationExitChatRoomIds = roomIds;
      },
      afterRemoveMember: async ({ organization, user, member }) => {
        const roomIds =
          (member as { organizationExitChatRoomIds?: string[] })
            .organizationExitChatRoomIds ?? [];
        await Promise.all([
          publishOrganizationExitChatRevocation(user.id, {
            revokedRoomIds: roomIds,
            statusMessages: [],
          }),
          deliverOrganizationCalendarInvalidationsNow(organization.id, user.id),
          disconnectLeaverSokoBotIntegrationsBestEffort(
            user.id,
            organization.id,
          ),
        ]);
      },
      beforeDeleteOrganization: async ({ organization, user }) => {
        // Polar stops charging for its Cusos first (ADR 0068), so a refused
        // revoke deletes nothing. A deletion refused anyway is refused before
        // it: the check repeats under the deletion's locks.
        throwIfOrganizationDeletionBlocked(
          await evaluateOrganizationDeletion(organization.id, user.id, prisma),
        );
        try {
          await revokeOrganizationCusoSubscriptions(organization.id);
        } catch (error) {
          if (!(error instanceof HTTPException)) throw error;
          throw new APIError("SERVICE_UNAVAILABLE", {
            code: "CMO_SUBSCRIPTION_REVOKE_FAILED",
            message: error.message,
          });
        }
        organization.stripeCustomerId = await prepareOrganizationForDeletion(
          organization.id,
          user.id,
          prisma,
        );
      },
      afterDeleteOrganization: async ({ organization }) => {
        waitUntil(
          runAsBackgroundWork(() =>
            deleteStripeCustomerBestEffort({
              stripeCustomerId: organization.stripeCustomerId,
              ownerType: "organization",
              ownerId: organization.id,
            }),
          ),
        );
      },
    },
    schema: {
      organization: {
        additionalFields: betterAuthOrganizationAdditionalFields,
      },
    },
    async sendInvitationEmail(data, request) {
      const inviteLink = `${webAppBaseUrl}/accept-invitation/${data.id}`;
      const { renderOrganizationInvitationEmail } = await import(
        "@sokosumi/email"
      );
      const email = await renderOrganizationInvitationEmail({
        invitationLink: inviteLink,
        invitorUsername: data.inviter.user.name,
        locale: getEmailLocale(request),
        organizationName: data.organization.name,
      });

      sendEmailInBackground(
        {
          to: data.email,
          tag: "invitation-email",
          subject: email.subject,
          html: email.html,
        },
        {
          label: "organization_invitation_email",
          extra: {
            invitationId: data.id,
            organizationId: data.organization.id,
          },
        },
      );
    },
    invitationLimit: LIMITS.ORGANIZATION_INVITATION_LIMIT,
    cancelPendingInvitationsOnReInvite: true,
    allowUserToCreateOrganization: true,
    organizationLimit: LIMITS.ORGANIZATION_LIMIT,
    invitationExpiresIn: TIME.INVITATION_EXPIRES,
  });
}
