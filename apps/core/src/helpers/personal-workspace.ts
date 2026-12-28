import * as Sentry from "@sentry/node";
import type { Workspace } from "@sokosumi/database";
import {
  ACTIVE_SUBSCRIPTION_STATUSES,
  ensureInitialLocalFreeSubscriptionPeriod,
  FREE_SUBSCRIPTION_PLAN,
  getCreditExpiryDate,
} from "@sokosumi/database/helpers";
import { isPrismaUniqueViolation } from "@sokosumi/database/prisma-unique-violation";
import {
  vendorGrantRepository,
  workspaceRepository,
} from "@sokosumi/database/repositories";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { CORE_API_ERROR_KINDS } from "@sokosumi/utils";
import { getEnv } from "@/config/env";
import { conflict, notFound } from "@/helpers/error";
import { isPrismaForeignKeyViolation } from "@/helpers/prisma";
import { applyRulesAfterDelete } from "@/helpers/user-deletion-crossing-rules";
import { isLastWorkspace } from "@/helpers/workspace-access";
import {
  checkWorkspaceDeletion,
  refuseJobsInWorkspace,
  workspaceHasDependents,
} from "@/helpers/workspace-deletion-crossing-rules";
import { grant, grantLocalFreePeriods } from "@/lib/credits/grant";
import { createNetworkScope } from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import { markOutOfCreditsTasksAsToppedUp } from "@/services/task-topup.service";

// Personal credits (free plan and signup bonus) belong to the personal
// workspace, so they start with it. Best effort: a failed grant must not undo
// the workspace. Deleting and recreating the workspace grants nothing new.
async function grantPersonalWorkspaceCredits(
  userId: string,
  workspaceCreatedAt: Date,
): Promise<void> {
  const { SIGNUP_BONUS_CREDITS, SIGNUP_BONUS_TTL_DAYS } = getEnv();
  const grantedAt = new Date();
  const expiresAt = getCreditExpiryDate(grantedAt, SIGNUP_BONUS_TTL_DAYS);

  // The free plan's credits are Mainnet's too.
  const mainnet = createNetworkScope("mainnet");
  try {
    await prisma.$transaction(async (tx) => {
      // Delete and recreate can leave two workspace creations granting at once.
      const [user] = await tx.$queryRaw<{ stripeCustomerId: string | null }[]>`
        SELECT "stripeCustomerId" FROM ${sharedTable("user")} WHERE "id" = ${userId}
        FOR NO KEY UPDATE
      `;
      if (!user) {
        return;
      }

      // Users from before this change already have a renewing free plan.
      const activeFreePlan = await tx.subscription.findFirst({
        where: {
          plan: FREE_SUBSCRIPTION_PLAN,
          referenceId: userId,
          status: { in: [...ACTIVE_SUBSCRIPTION_STATUSES] },
        },
        select: { id: true },
      });

      let freePlanGranted = false;
      if (!activeFreePlan) {
        const { grantsCreated } =
          await ensureInitialLocalFreeSubscriptionPeriod(
            {
              createdAt: workspaceCreatedAt,
              grantCredits: grantLocalFreePeriods(mainnet, tx),
              kind: "user",
              stripeCustomerId: user.stripeCustomerId,
              userId,
            },
            tx,
          );
        freePlanGranted = grantsCreated > 0;
      }

      // The sign-up bonus is Mainnet's. The wake below covers it and the
      // free plan together, so the grant does not wake by itself.
      const { outcome } = await grant({
        scope: mainnet,
        tx,
        kind: "signup_bonus",
        userId,
        credits: SIGNUP_BONUS_CREDITS,
        expiresAt,
        wakeTasks: false,
      });
      const bonusGranted = outcome === "granted";

      if (freePlanGranted || bonusGranted) {
        await markOutOfCreditsTasksAsToppedUp({
          organizationId: null,
          tx,
          userId,
        });
      }
    });
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        context: "personal_workspace_credits",
      },
      extra: {
        userId,
      },
    });
  }
}

/**
 * Creates the user's one personal workspace and makes it preferred by
 * clearing preferredOrganizationId. Conflicts when one already exists.
 * Grants the personal credits: the free plan and the signup bonus.
 */
export async function createPersonalWorkspace(
  userId: string,
): Promise<Workspace> {
  const workspace = await prisma.$transaction(async (tx) => {
    const existing = await tx.workspace.findUnique({
      where: { userId },
    });

    if (existing) {
      throw conflict("Personal workspace already exists");
    }

    let createdWorkspace: Workspace;
    try {
      createdWorkspace = await tx.workspace.create({
        data: { userId },
      });
    } catch (error) {
      if (isPrismaUniqueViolation(error)) {
        throw conflict("Personal workspace already exists");
      }
      throw error;
    }

    await vendorGrantRepository.ensureServiceplanWorkspaceGrantOnCreate({
      workspaceId: createdWorkspace.id,
      resolvedByUserId: userId,
      tx,
    });

    // The same seed the repository's creation path uses. A workspace
    // with no Files vocabulary produces no tags at all, silently, and this
    // is the one creation path that does not go through
    // `workspaceRepository`.
    await workspaceRepository.seedCuratedVocabulary(createdWorkspace.id, tx);

    await tx.user.update({
      where: { id: userId },
      data: { preferredOrganizationId: null },
    });

    return createdWorkspace;
  });

  await grantPersonalWorkspaceCredits(userId, workspace.createdAt);

  return workspace;
}

/**
 * Deletes the user's personal workspace. Refused when it is missing (404),
 * when it is their last workspace, or while jobs or tasks still use it (409).
 * Without a preferred organization, a remaining membership becomes preferred
 * first, so the next session opens a workspace that still exists.
 */
export async function deletePersonalWorkspace(
  userId: string,
): Promise<Workspace> {
  return await prisma.$transaction(async (tx) => {
    const existing = await tx.workspace.findUnique({
      where: { userId },
    });

    if (!existing) {
      throw notFound("Personal workspace is missing", {
        kind: CORE_API_ERROR_KINDS.PERSONAL_WORKSPACE_MISSING,
      });
    }

    if (await isLastWorkspace(userId, { type: "personal" }, tx)) {
      throw conflict("Cannot delete the user's last workspace", {
        kind: CORE_API_ERROR_KINDS.LAST_WORKSPACE,
      });
    }

    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { preferredOrganizationId: true },
    });
    if (user?.preferredOrganizationId == null) {
      const remainingMembership = await tx.member.findFirst({
        where: { userId },
        select: { organizationId: true },
      });
      if (remainingMembership) {
        await tx.user.update({
          where: { id: userId },
          data: {
            preferredOrganizationId: remainingMembership.organizationId,
          },
        });
      }
    }

    // The runtime locks its Bot before inserting into the Workspace. An
    // early Workspace lock would deadlock against the Bot cascade.
    const refuse = () => {
      throw workspaceHasDependents();
    };
    const candidates = await checkWorkspaceDeletion(tx, existing.id, refuse);
    await refuseJobsInWorkspace(tx, existing.id, refuse);
    try {
      await tx.workspace.delete({
        where: { id: existing.id },
      });
    } catch (error) {
      if (isPrismaForeignKeyViolation(error)) {
        throw workspaceHasDependents();
      }
      throw error;
    }

    await applyRulesAfterDelete(tx, candidates);
    return existing;
  });
}
