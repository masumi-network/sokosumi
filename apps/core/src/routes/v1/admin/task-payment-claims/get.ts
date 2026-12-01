import { createRoute } from "@hono/zod-openapi";
import { TaskPaymentClaimStatus } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { getEnv } from "@/config/env";
import { internalServerError } from "@/helpers/error";
import {
  jsonErrorResponse,
  jsonPaginatedSuccessResponse,
} from "@/helpers/openapi";
import {
  createPaginationMeta,
  parseCursorPagination,
} from "@/helpers/pagination";
import { ok } from "@/helpers/response";
import {
  type NetworkScope,
  networkUsesSharedSchema,
} from "@/lib/db/network-scope";
import prisma from "@/lib/db/prisma";
import type { OpenAPIHonoWithAuth } from "@/lib/hono";
import { requireAdminAuthContext } from "@/middleware/auth";
import { resolveCallerNetwork } from "@/middleware/network-scope";
import {
  adminTaskPaymentClaimListQuerySchema,
  adminTaskPaymentClaimListSchema,
} from "@/schemas/admin-task-payment-claim.schema";

const route = createRoute({
  method: "get",
  path: "/",
  operationId: "listAdminTaskPaymentClaimsRequiringReview",
  description:
    "List pending task payment claims that exceeded automatic retry limits and require operator review (admin only).",
  tags: ["Admin"],
  request: { query: adminTaskPaymentClaimListQuerySchema },
  responses: {
    200: jsonPaginatedSuccessResponse(
      adminTaskPaymentClaimListSchema,
      "Task payment claims requiring review",
    ),
    401: jsonErrorResponse("Unauthorized"),
    403: jsonErrorResponse("Forbidden"),
    500: jsonErrorResponse("Internal Server Error"),
  },
});

export default function mount(app: OpenAPIHonoWithAuth) {
  app.openapi(route, async (c) => {
    requireAdminAuthContext(c.var.authContext);
    const { cursor, take } = parseCursorPagination(c.req.valid("query"));
    const takePlusOne = take + 1;
    const caller = resolveCallerNetwork(c);
    const [claims, total] =
      !networkUsesSharedSchema() &&
      caller.network === "mainnet" &&
      !caller.mismatchError
        ? await listMainnetReviewPage(c.var.networkScope, cursor, takePlusOne)
        : await listDeploymentReviewPage(cursor, takePlusOne);

    const hasMore = claims.length === takePlusOne;
    const items = claims.slice(0, take).map((claim) => {
      if (!claim.reviewRequiredAt) {
        throw internalServerError(
          `Reviewed task payment claim ${claim.id} has no review timestamp`,
        );
      }
      const { transaction, ...claimData } = claim;
      return {
        ...claimData,
        reviewRequiredAt: claim.reviewRequiredAt,
        user: transaction.user,
      };
    });
    const pagination = createPaginationMeta(
      items,
      total,
      take,
      hasMore,
      cursor,
    );

    return ok(c, adminTaskPaymentClaimListSchema.parse(items), pagination);
  });
}

function listDeploymentReviewPage(
  cursor: string | undefined,
  takePlusOne: number,
) {
  const where = {
    network: getEnv().NETWORK,
    status: TaskPaymentClaimStatus.PENDING,
    reviewRequiredAt: { not: null },
  } as const;
  return prisma.$transaction([
    prisma.taskPaymentClaim.findMany({
      where,
      take: takePlusOne,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      orderBy: [{ reviewRequiredAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        createdAt: true,
        updatedAt: true,
        network: true,
        blockchainIdentifier: true,
        failureReason: true,
        attemptCount: true,
        lastAttemptAt: true,
        nextAttemptAt: true,
        reviewRequiredAt: true,
        taskEventId: true,
        transactionId: true,
        transaction: {
          select: {
            user: { select: { id: true, name: true, email: true } },
          },
        },
      },
    }),
    prisma.taskPaymentClaim.count({ where }),
  ]);
}

type ReviewClaim = Omit<
  Awaited<ReturnType<typeof listDeploymentReviewPage>>[0][number],
  "transaction"
>;

function listMainnetReviewPage(
  scope: NetworkScope,
  cursor: string | undefined,
  takePlusOne: number,
) {
  // The batch on today's layout reads claims, debits, users and total under
  // successive Read Committed snapshots. Keep the same cuts on one connection.
  return scope.netTransactionOnce(
    async (tx) => {
      // Prisma discards the page when the cursor is no longer in the review
      // set. Apply that test at the anchor so only this page reaches the driver.
      const after = cursor
        ? PrismaRaw.sql`AND (c."reviewRequiredAt", c.id) > (
            SELECT anchor."reviewRequiredAt", anchor.id
            FROM ${scope.networkTable("task_payment_claim")} AS anchor
            WHERE anchor.id = ${cursor} AND anchor.network = 'Mainnet'
              AND anchor.status = 'PENDING' AND anchor."reviewRequiredAt" IS NOT NULL
          )`
        : PrismaRaw.empty;
      const claims = await tx.$queryRaw<ReviewClaim[]>`
        SELECT c.id, c."createdAt", c."updatedAt", c.network, c."blockchainIdentifier",
               c."failureReason", c."attemptCount", c."lastAttemptAt", c."nextAttemptAt",
               c."reviewRequiredAt", c."taskEventId", c."transactionId"
        FROM ${scope.networkTable("task_payment_claim")} AS c
        WHERE c.network = 'Mainnet' AND c.status = 'PENDING' AND c."reviewRequiredAt" IS NOT NULL
        ${after}
        ORDER BY c."reviewRequiredAt", c.id LIMIT ${takePlusOne}
      `;
      const debits = await tx.transaction.findMany({
        where: { id: { in: claims.map((c) => c.transactionId) } },
        select: { id: true, userId: true },
      });
      const userIds = debits.flatMap(({ userId }) =>
        userId === null ? [] : [userId],
      );
      const users = await tx.$queryRaw<
        { id: string; name: string; email: string }[]
      >`
        SELECT id, name, email FROM ${sharedTable("user")} WHERE id = ANY(${userIds}::text[])
      `;
      const payers = new Map(users.map((user) => [user.id, user]));
      const payerIds = new Map(debits.map((debit) => [debit.id, debit.userId]));
      const page = claims.map((claim) => {
        const payer = payerIds.get(claim.transactionId);
        return {
          ...claim,
          transaction: {
            user: payer == null ? null : (payers.get(payer) ?? null),
          },
        };
      });
      const total = await tx.taskPaymentClaim.count({
        where: {
          network: "Mainnet",
          status: TaskPaymentClaimStatus.PENDING,
          reviewRequiredAt: { not: null },
        },
      });
      return [page, total] as const;
    },
    { timeout: 5000 },
  );
}
