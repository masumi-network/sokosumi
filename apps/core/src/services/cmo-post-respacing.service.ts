import type { SocialPostStatus } from "@sokosumi/database";
import { HTTPException } from "hono/http-exception";

import prisma from "@/lib/db/prisma";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";
import {
  type CmoRespaceMove,
  cmoPieceKey,
  cmoRespacePlan,
} from "@/services/cmo-post-spacing";
import { planTimeZones } from "@/services/marketing-strategy.service";
import {
  scheduleSocialPost,
  updateSocialPost,
} from "@/services/social-posts.service";

/** Posts that move when they crowd the calendar. */
const MOVABLE: readonly SocialPostStatus[] = ["SCHEDULED", "NEEDS_APPROVAL"];
/** Posts that hold their time: sent today, being sent, or not made yet. */
const HELD: readonly SocialPostStatus[] = ["DRAFT", "PUBLISHING", "PUBLISHED"];
/** A post this close to going out is left alone. */
const IN_FLIGHT_MS = 30 * 60_000;
const DAY_MS = 86_400_000;

export interface CmoRespaceResult extends CmoRespaceMove {
  projectId: string;
  projectName: string;
  status: SocialPostStatus;
  applied: boolean;
  error: string | null;
}

/**
 * Respaces every live Cuso's upcoming posts (or one Project's) to the
 * spacing rule, and with `apply` moves them through Social's own schedule
 * and edit paths as the person who scheduled them, so a post keeps its
 * status. A post written by a person (no Cuso planning) never moves.
 */
export async function respaceCmoUpcomingPosts(input: {
  projectId?: string;
  apply: boolean;
  now?: Date;
}): Promise<{ checked: number; moves: CmoRespaceResult[] }> {
  const now = input.now ?? new Date();
  const posts = await prisma.socialPost.findMany({
    where: {
      ...(input.projectId ? { projectId: input.projectId } : {}),
      status: { in: [...MOVABLE, ...HELD] },
      scheduledAt: { gte: new Date(now.getTime() - DAY_MS) },
      project: {
        testCopyOfProjectId: null,
        sokoBots: { some: LIVE_CUSO_WHERE },
      },
    },
    orderBy: [{ scheduledAt: "asc" }, { id: "asc" }],
    select: {
      id: true,
      projectId: true,
      workspaceId: true,
      provider: true,
      status: true,
      scheduledAt: true,
      timezone: true,
      revision: true,
      planning: true,
      scheduledByUserId: true,
      creatorUserId: true,
      project: {
        select: {
          name: true,
          workspace: { select: { userId: true, organizationId: true } },
        },
      },
    },
  });
  const byProject = Map.groupBy(posts, (post) => post.projectId);
  const zones = await planTimeZones([...byProject.keys()]);
  const results: CmoRespaceResult[] = [];
  for (const [projectId, own] of byProject) {
    const timeZone =
      zones.get(projectId) ??
      own.find((post) => post.timezone)?.timezone ??
      "UTC";
    const moves = cmoRespacePlan({
      timeZone,
      now,
      posts: own.flatMap((post) =>
        post.scheduledAt
          ? [
              {
                id: post.id,
                provider: post.provider,
                piece: cmoPieceKey(post),
                scheduledAt: post.scheduledAt,
                movable:
                  MOVABLE.includes(post.status) &&
                  post.planning !== null &&
                  post.scheduledAt.getTime() > now.getTime() + IN_FLIGHT_MS,
              },
            ]
          : [],
      ),
    });
    for (const move of moves) {
      const post = own.find((item) => item.id === move.id)!;
      const result: CmoRespaceResult = {
        ...move,
        projectId,
        projectName: post.project.name,
        status: post.status,
        applied: false,
        error: null,
      };
      const userId =
        post.scheduledByUserId ??
        post.creatorUserId ??
        post.project.workspace.userId;
      if (input.apply && !userId) result.error = "No person to move it as";
      else if (input.apply && userId) {
        const scope = {
          projectId,
          workspaceId: post.workspaceId,
          organizationId: post.project.workspace.organizationId,
          userId,
          postId: post.id,
          revision: post.revision,
          scheduledAt: move.to,
        };
        try {
          await (post.status === "SCHEDULED"
            ? scheduleSocialPost(scope)
            : updateSocialPost(scope));
          result.applied = true;
        } catch (error) {
          if (!(error instanceof HTTPException)) throw error;
          result.error = error.message;
        }
      }
      results.push(result);
    }
  }
  return { checked: posts.length, moves: results };
}
