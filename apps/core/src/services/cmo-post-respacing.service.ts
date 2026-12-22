import type { SocialPostStatus } from "@sokosumi/database";
import { HTTPException } from "hono/http-exception";

import { heldForHumanReview } from "@/helpers/cmo-post-plan";
import { jsonInput } from "@/helpers/prisma-json";
import prisma from "@/lib/db/prisma";
import { serializableTransaction } from "@/lib/db/transaction";
import { LIVE_CUSO_WHERE } from "@/services/cmo-cuso.service";
import {
  type CmoRespaceMove,
  cmoPieceKey,
  cmoRespacePlan,
} from "@/services/cmo-post-spacing";
import { planTimeZones } from "@/services/marketing-strategy.service";
import { moveSocialPostTime } from "@/services/social-posts.service";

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
 * spacing rule. With `apply` each post moves its time only (status, approval
 * and scheduler stay) and the move is kept as a `POST_RESCHEDULED` Project
 * event with the admin who ran it and why. A post written by a person (no
 * Cuso planning) or held for Alexa's review never moves.
 */
export async function respaceCmoUpcomingPosts(input: {
  projectId?: string;
  apply: boolean;
  /** The admin running it, kept on each move's event. */
  actorUserId: string;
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
      project: { select: { name: true } },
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
                  !heldForHumanReview(post.planning) &&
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
      if (input.apply) {
        try {
          await serializableTransaction(async (tx) => {
            await moveSocialPostTime(
              {
                projectId,
                workspaceId: post.workspaceId,
                postId: post.id,
                revision: post.revision,
                scheduledAt: move.to,
              },
              tx,
            );
            await tx.projectEvent.create({
              data: {
                projectId,
                eventKey: `post-rescheduled:${post.id}:${post.revision}`,
                kind: "POST_RESCHEDULED",
                actorUserId: input.actorUserId,
                reason: move.reason,
                payload: jsonInput({
                  postId: post.id,
                  provider: post.provider,
                  from: move.from.toISOString(),
                  to: move.to.toISOString(),
                }),
              },
            });
          }, "Social post changed while respacing");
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
