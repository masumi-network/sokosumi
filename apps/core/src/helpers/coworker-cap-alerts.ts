import { MemberRole, NotificationKind } from "@sokosumi/database";
import { netTable } from "@sokosumi/database/sql-tables";
import { convertCentsToCredits } from "@sokosumi/utils";

import { createNotification } from "@/helpers/notifications";
import prisma from "@/lib/db/prisma";
import { emitCoreWarning } from "@/lib/evlog";
import type { Network } from "@/lib/network";

const CAP_ALERT_WARNING_PERCENT = 80n;
const CAP_ALERT_EXHAUSTED_PERCENT = 100n;
const ROLLING_24H_MS = 24 * 60 * 60 * 1_000;
const ROLLING_30D_MS = 30 * 24 * 60 * 60 * 1_000;
export const COMMIT_VERIFY_DELAYS_MS = [
  50, 200, 500, 1_500, 3_000, 5_000, 10_000,
] as const;

export interface CoworkerCapAlertCheck {
  coworkerId: string;
  workspaceId: string;
  grantId: string;
  network?: Network;
  transactionId?: string;
  maxDailyCents: bigint | null;
  maxMonthlyCents: bigint | null;
  spent24hAfterCents: bigint;
  spent30dAfterCents: bigint;
  commitVerifyDelaysMs?: readonly number[];
}

async function waitForCommittedTransaction(
  network: Network,
  transactionId: string,
  delaysMs: readonly number[] = COMMIT_VERIFY_DELAYS_MS,
): Promise<boolean> {
  const txTable = netTable(network, "Transaction");
  for (const delayMs of delaysMs) {
    if (delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    const rows = await prisma.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM ${txTable}
      WHERE "id" = ${transactionId}
      LIMIT 1
    `;
    if (rows.length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Best-effort post-commit 80% / 100% cap alert notifications (deduplicated once
 * per rolling window) delivered to Personal owner or Org OWNER/ADMINs.
 */
export async function emitCoworkerCapAlertsIfNeeded(
  check: CoworkerCapAlertCheck,
): Promise<void> {
  try {
    const thresholds: Array<{
      window: "24h" | "30d";
      bucket: string;
      percent: 80 | 100;
      spentCents: bigint;
      limitCents: bigint;
    }> = [];

    const nowMs = Date.now();
    const dayBucket = Math.floor(nowMs / ROLLING_24H_MS);
    const monthBucket = Math.floor(nowMs / ROLLING_30D_MS);

    if (check.maxDailyCents && check.maxDailyCents > 0n) {
      const pct = (check.spent24hAfterCents * 100n) / check.maxDailyCents;
      if (pct >= CAP_ALERT_EXHAUSTED_PERCENT) {
        thresholds.push({
          window: "24h",
          bucket: `24h:${dayBucket}:100`,
          percent: 100,
          spentCents: check.spent24hAfterCents,
          limitCents: check.maxDailyCents,
        });
      } else if (pct >= CAP_ALERT_WARNING_PERCENT) {
        thresholds.push({
          window: "24h",
          bucket: `24h:${dayBucket}:80`,
          percent: 80,
          spentCents: check.spent24hAfterCents,
          limitCents: check.maxDailyCents,
        });
      }
    }

    if (check.maxMonthlyCents && check.maxMonthlyCents > 0n) {
      const pct = (check.spent30dAfterCents * 100n) / check.maxMonthlyCents;
      if (pct >= CAP_ALERT_EXHAUSTED_PERCENT) {
        thresholds.push({
          window: "30d",
          bucket: `30d:${monthBucket}:100`,
          percent: 100,
          spentCents: check.spent30dAfterCents,
          limitCents: check.maxMonthlyCents,
        });
      } else if (pct >= CAP_ALERT_WARNING_PERCENT) {
        thresholds.push({
          window: "30d",
          bucket: `30d:${monthBucket}:80`,
          percent: 80,
          spentCents: check.spent30dAfterCents,
          limitCents: check.maxMonthlyCents,
        });
      }
    }

    if (thresholds.length === 0) return;

    // Verify the triggering debit actually committed (never alert on a
    // rolled-back serializable transaction).
    if (check.transactionId && check.network) {
      const committed = await waitForCommittedTransaction(
        check.network,
        check.transactionId,
        check.commitVerifyDelaysMs,
      );
      if (!committed) {
        emitCoreWarning(
          {
            operation: "coworker_cap_alert_unconfirmed_tx",
            coworkerId: check.coworkerId,
            grantId: check.grantId,
            workspaceId: check.workspaceId,
            network: check.network,
            transactionId: check.transactionId,
          },
          {
            message:
              "Skipped Coworker cap alert because triggering debit transaction was not observed committed",
            why: "The enclosing transaction either rolled back or exceeded the commit-verification window.",
            fix: "Check whether the debit rolled back or if long-running debit transactions need a longer verification window.",
          },
        );
        return;
      }
    }

    const [workspace, coworker] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: check.workspaceId },
        select: { userId: true, organizationId: true },
      }),
      prisma.coworker.findUnique({
        where: { id: check.coworkerId },
        select: { name: true },
      }),
    ]);
    if (!workspace) return;

    const recipientUserIds: string[] = [];
    if (workspace.organizationId) {
      const admins = await prisma.member.findMany({
        where: {
          organizationId: workspace.organizationId,
          role: { in: [MemberRole.OWNER, MemberRole.ADMIN] },
        },
        select: { userId: true },
      });
      for (const admin of admins) recipientUserIds.push(admin.userId);
    } else if (workspace.userId) {
      recipientUserIds.push(workspace.userId);
    }

    for (const alert of thresholds) {
      for (const userId of recipientUserIds) {
        await createNotification({
          userId,
          kind: NotificationKind.SYSTEM,
          referenceId: check.grantId,
          eventId: `${check.grantId}:${alert.bucket}`,
          messageKey:
            alert.percent === 100
              ? "Notifications.Billing.coworkerCapReached"
              : "Notifications.Billing.coworkerCapWarning",
          messageParams: {
            coworkerName: coworker?.name ?? "Coworker",
            window: alert.window,
            percent: alert.percent,
            spentCredits: convertCentsToCredits(alert.spentCents),
            limitCredits: convertCentsToCredits(alert.limitCents),
          },
          metadata: {
            coworkerId: check.coworkerId,
            grantId: check.grantId,
            workspaceId: check.workspaceId,
          },
        });
      }
    }
  } catch {
    // Cap alerts are best-effort and must never fail a committed debit.
  }
}
