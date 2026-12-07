import { workspaceRepository } from "@sokosumi/database/repositories";

import { requireAuthorizedUserContext } from "@/helpers/coworker-user-context-binding";
import { requireDriveStoreMatchesActiveWorkspace } from "@/helpers/drive-file-access";
import { forbidden, unprocessableEntity } from "@/helpers/error";
import { resolveWorkspaceForContextOrNotFound } from "@/helpers/personal-workspace-error";
import prisma from "@/lib/db/prisma";
import type { FileActor } from "@/lib/files/actor";
import { resolveFileActor } from "@/lib/files/actor";
import {
  type AuthenticationContext,
  isUserAuthContext,
} from "@/middleware/auth";
import type { WorkspaceContext } from "@/middleware/workspace";

/**
 * Bind a Files request to one workspace and one actor.
 *
 * This reuses the Drive gate rather than introducing a second one: a reader
 * who cannot list the store cannot search it either, and the store-to-active-
 * workspace binding that `requireDriveFileAccess` enforces still applies.
 */
export interface FileRequestContext {
  workspaceId: string;
  actor: FileActor;
  scope: "user" | "organization";
  ownerId: string;
}

export async function resolveFileRequestContext(input: {
  authContext: AuthenticationContext;
  scope: "me" | "org";
  organizationId?: string;
  workspaceContext?: WorkspaceContext | null;
}): Promise<FileRequestContext> {
  const userContext = await requireAuthorizedUserContext(input.authContext);

  if (input.scope === "org" && !input.organizationId) {
    throw unprocessableEntity("organizationId is required when scope=org");
  }

  const storeScope = input.scope === "me" ? "user" : "organization";
  const ownerId =
    input.scope === "me"
      ? userContext.userId
      : (input.organizationId as string);

  requireDriveStoreMatchesActiveWorkspace(userContext, storeScope, ownerId);

  let workspaceId: string;
  if (storeScope === "user") {
    if (userContext.userId !== ownerId) {
      throw forbidden("You can only access your own personal drive files");
    }
    if (
      input.workspaceContext &&
      input.workspaceContext.organizationId === null &&
      input.workspaceContext.userId === userContext.userId
    ) {
      workspaceId = input.workspaceContext.workspaceId;
    } else {
      const workspace = await resolveWorkspaceForContextOrNotFound(
        userContext.userId,
        null,
        prisma,
      );
      workspaceId = workspace.id;
    }
  } else {
    const hasVerifiedMembership =
      isUserAuthContext(input.authContext) &&
      input.authContext.organizationId === ownerId &&
      input.authContext.activeOrganizationMembership !== undefined;

    if (!hasVerifiedMembership) {
      const member = await prisma.member.findUnique({
        where: {
          userId_organizationId: {
            userId: userContext.userId,
            organizationId: ownerId,
          },
        },
        select: { id: true },
      });
      if (!member) {
        throw forbidden(
          "You can only access organization drive files if you are a member",
        );
      }
    }

    if (input.workspaceContext?.organizationId === ownerId) {
      workspaceId = input.workspaceContext.workspaceId;
    } else {
      const workspace = await workspaceRepository.resolveWorkspaceForContext(
        userContext.userId,
        ownerId,
        prisma,
      );
      workspaceId = workspace.id;
    }
  }

  return {
    workspaceId,
    // The store this request is for, which the Drive gate above has
    // just authorized — not the caller's active organization, which an
    // API-key or OAuth context never has.
    actor: resolveFileActor(userContext, {
      organizationId: storeScope === "organization" ? ownerId : null,
    }),
    scope: storeScope,
    ownerId,
  };
}
