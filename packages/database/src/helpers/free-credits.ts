import { convertCreditsToCents } from "@sokosumi/utils";

import {
  CreditBucketReferenceType,
  type Prisma,
} from "../generated/prisma/client.js";
import { buildFreeCreditReferenceId } from "./credit.js";
import type { CreditBucketProjectOption } from "./credit-bucket-scope.js";
import { insertCreditGrant } from "./credit-grant-sql.js";

export class GrantFreeCreditsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrantFreeCreditsError";
  }
}

/** A `projectId` makes them Project credits of the organization (ADR 0067). */
interface GrantFreeCreditsParams extends CreditBucketProjectOption {
  credits: number;
  /** FREE unless the grant has a type of its own (Tester credits). */
  referenceType?:
    | typeof CreditBucketReferenceType.FREE
    | typeof CreditBucketReferenceType.CMO_TESTER_CREDITS;
  expiresAt: Date | null;
  grantId: string;
  organizationId: string | null;
  referenceNote: string | null;
  /** The admin who made the grant, when one did. */
  grantedByUserId?: string;
  splitSql?: boolean;
  targetId: string;
  targetType: "user" | "organization";
  transactionUserId: string | null;
}

interface GrantFreeCreditsResult {
  bucketId: string;
}

export async function grantFreeCredits(
  params: GrantFreeCreditsParams,
  tx: Prisma.TransactionClient,
): Promise<GrantFreeCreditsResult> {
  if (
    !Number.isFinite(params.credits) ||
    !Number.isInteger(params.credits) ||
    params.credits <= 0
  ) {
    throw new GrantFreeCreditsError("Free credits must be a positive integer");
  }

  if (params.targetType === "user" && params.organizationId !== null) {
    throw new GrantFreeCreditsError(
      "User free credits cannot be scoped to an organization",
    );
  }

  if (params.targetType === "organization" && params.organizationId === null) {
    throw new GrantFreeCreditsError(
      "Organization free credits require an organization id",
    );
  }

  if (params.targetType === "user" && params.projectId) {
    throw new GrantFreeCreditsError(
      "User free credits cannot be scoped to a Project",
    );
  }

  if (params.targetType === "user" && params.transactionUserId === null) {
    throw new GrantFreeCreditsError(
      "User free credits require a transaction actor user id",
    );
  }

  if (
    params.targetType === "organization" &&
    params.transactionUserId !== null
  ) {
    throw new GrantFreeCreditsError(
      "Organization free credits must not stamp a transaction actor",
    );
  }

  const referenceId = buildFreeCreditReferenceId({
    grantId: params.grantId,
    targetId: params.targetId,
    targetType: params.targetType,
  });
  const amount = convertCreditsToCents(params.credits);
  const bucketUserId = params.targetType === "user" ? params.targetId : null;

  if (params.splitSql) {
    const { bucketId } = await insertCreditGrant(
      {
        amount,
        expiresAt: params.expiresAt,
        organizationId: params.organizationId,
        projectId: params.projectId,
        referenceId,
        referenceNote: params.referenceNote,
        grantedByUserId: params.grantedByUserId,
        referenceType: params.referenceType ?? CreditBucketReferenceType.FREE,
        transactionUserId: params.transactionUserId,
        userId: bucketUserId,
      },
      tx,
    );

    return { bucketId };
  }

  const transaction = await tx.transaction.create({
    data: {
      amount,
      organizationId: params.organizationId,
      userId: params.transactionUserId,
      sourceCreditBucket: {
        create: {
          amount,
          expiresAt: params.expiresAt,
          organizationId: params.organizationId,
          ...(params.projectId !== undefined && {
            projectId: params.projectId,
          }),
          referenceId,
          referenceNote: params.referenceNote,
          ...(params.grantedByUserId && {
            grantedByUserId: params.grantedByUserId,
          }),
          referenceType: params.referenceType ?? CreditBucketReferenceType.FREE,
          userId: bucketUserId,
        },
      },
    },
    select: {
      sourceCreditBucket: {
        select: { id: true },
      },
    },
  });

  const bucketId = transaction.sourceCreditBucket?.id;
  if (!bucketId) {
    throw new Error("Failed to create free credit bucket");
  }

  return { bucketId };
}
