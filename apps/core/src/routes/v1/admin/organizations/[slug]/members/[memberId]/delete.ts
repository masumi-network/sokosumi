import { createRoute } from "@hono/zod-openapi";
import { OrganizationOwnerRetentionError } from "@sokosumi/database/helpers";
import { memberRepository } from "@sokosumi/database/repositories";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { deliverOrganizationCalendarInvalidationsNow } from "@/helpers/calendar-invalidation";
import {
  applyOrganizationExitChatRevocation,
  type OrganizationExitChatRevocationResult,
  publishOrganizationExitChatRevocation,
} from "@/helpers/chat-room-organization-exit";
import { badRequest, notFound } from "@/helpers/error";
import { jsonErrorResponse } from "@/helpers/openapi";
import { empty } from "@/helpers/response";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { adminOrganizationMemberIdParamSchema } from "@/schemas/admin.schema";
import { disconnectLeaverSokoBotIntegrationsBestEffort } from "@/services/soko-bot-integration-leaver.service";

const route = createRoute({
  method: "delete",
  path: "/{slug}/members/{memberId}",
  operationId: "removeAdminOrganizationMember",
  description: "Remove a member from an organization (admin only).",
  tags: ["Admin"],
  request: {
    params: adminOrganizationMemberIdParamSchema,
  },
  responses: {
    204: {
      description: "Member removed",
    },
    400: jsonErrorResponse("Bad Request"),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    404: jsonErrorResponse("Not Found"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    const { slug, memberId } = c.req.valid("param");

    const organization = await prisma.organization.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!organization) {
      throw notFound("Organization not found");
    }

    const member = await prisma.member.findFirst({
      where: {
        id: memberId,
        organizationId: organization.id,
      },
    });
    if (!member) {
      throw notFound("Member not found");
    }

    let chatRevocation: OrganizationExitChatRevocationResult = {
      revokedRoomIds: [],
      statusMessages: [],
    };
    try {
      // Hard-leave rooms before deleting the Member row (same order as BA
      // beforeRemoveMember). Member DELETE also fires the DB hard-leave
      // trigger (covers BA leaveOrganization, which has no hooks) — no-op
      // when app already cleaned.
      chatRevocation = await prisma.$transaction(async (tx) => {
        // Calendar/chat fanout locks Member before room membership. Match that
        // order so removal cannot deadlock while a notification is publishing.
        await tx.$queryRaw`
          SELECT id
          FROM ${sharedTable("member")}
          WHERE id = ${memberId}
            AND "organizationId" = ${organization.id}
          FOR UPDATE
        `;
        const revocation = await applyOrganizationExitChatRevocation(
          tx,
          member.userId,
          organization.id,
        );
        await memberRepository.removeMember(memberId, organization.id, tx);
        return revocation;
      });
    } catch (error) {
      if (error instanceof OrganizationOwnerRetentionError) {
        throw badRequest(error.message);
      }
      throw error;
    }

    // awaited-publish: Revocation notice: the removed member's open tabs must drop the room
    // awaited-publish: before this answer says the removal happened.
    await Promise.all([
      publishOrganizationExitChatRevocation(member.userId, chatRevocation),
      deliverOrganizationCalendarInvalidationsNow(
        organization.id,
        member.userId,
      ),
      disconnectLeaverSokoBotIntegrationsBestEffort(
        member.userId,
        organization.id,
      ),
    ]);

    return empty(c);
  });
}
