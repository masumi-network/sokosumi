"use client";

import type { AdminCmoReviewStuckResponse } from "@sokosumi/core-client";
import { AlertTriangle, Ban } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { cancelAdminCmoReviewOverdueAction } from "@/lib/actions/admin-cmo-review/action";
import { cn } from "@/lib/utils";

type StuckProject = AdminCmoReviewStuckResponse["projects"][number];

const CANCEL_BATCH = 200;

type CancelOutcome =
  | { ok: true; canceled: number; failed: number }
  | { ok: false; canceled: number; message: string };

/**
 * Cancels no more than the confirmed count, and only posts already overdue
 * when the list was read. Posts that fail are skipped on the next batch.
 */
async function cancelConfirmedOverdue(
  projectId: string,
  confirmed: number,
  scheduledBefore: string,
): Promise<CancelOutcome> {
  let canceled = 0;
  const skipIds: string[] = [];
  while (canceled + skipIds.length < confirmed) {
    const count = Math.min(confirmed - canceled - skipIds.length, CANCEL_BATCH);
    const result = await cancelAdminCmoReviewOverdueAction({
      input: { projectId, scheduledBefore, count, skipIds: [...skipIds] },
    });
    if (!result.ok)
      return { ok: false, canceled, message: result.error.message ?? "" };
    canceled += result.value.canceled;
    skipIds.push(...result.value.failed.map(({ id }) => id));
    if (!result.value.more) break;
  }
  return { ok: true, canceled, failed: skipIds.length };
}

interface CmoReviewStuckProps {
  stuck: AdminCmoReviewStuckResponse;
  onChanged: () => void;
}

/** Posts that are not going out as planned, per workspace, with a bulk cancel for the overdue ones. */
export function CmoReviewStuck({ stuck, onChanged }: CmoReviewStuckProps) {
  const t = useTranslations("App.Admin.CmoReview.stuck");
  const formatter = useFormatter();
  const [confirming, setConfirming] = useState<StuckProject | null>(null);
  const [isCanceling, setIsCanceling] = useState(false);

  if (stuck.projects.length === 0) return null;

  async function handleCancelOverdue() {
    if (!confirming || isCanceling) return;
    setIsCanceling(true);
    try {
      const outcome = await cancelConfirmedOverdue(
        confirming.projectId,
        confirming.overdueCount,
        new Date(stuck.overdueBefore).toISOString(),
      );
      if (!outcome.ok) {
        toast.error(outcome.message || t("failed"));
        if (outcome.canceled > 0) onChanged();
        return;
      }
      const { canceled, failed } = outcome;
      if (failed > 0) {
        toast.warning(t("partial", { canceled, failed }));
      } else {
        toast.success(t("canceled", { count: canceled }));
      }
      setConfirming(null);
      onChanged();
    } catch {
      toast.error(t("failed"));
    } finally {
      setIsCanceling(false);
    }
  }

  return (
    <section
      aria-labelledby="cmo-review-stuck-title"
      data-testid="cmo-review-stuck"
      className={HOLDER_CLASS}
    >
      <div className="mb-3 space-y-0.5">
        <h2
          id="cmo-review-stuck-title"
          className="flex items-center gap-2 text-base font-semibold"
        >
          <AlertTriangle className="size-4" aria-hidden />
          {t("title")}
          <Badge variant="secondary">{formatter.number(stuck.total)}</Badge>
        </h2>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
        {stuck.truncated && (
          <p className="text-muted-foreground text-xs">{t("truncated")}</p>
        )}
      </div>
      <ul className="space-y-2">
        {stuck.projects.map((project) => (
          <li
            key={project.projectId}
            className={cn(
              HOLDER_ITEM_CLASS,
              "flex flex-wrap items-start justify-between gap-3 rounded-lg p-3",
            )}
          >
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {project.businessName}
                </span>
                <span className="text-muted-foreground text-xs">
                  {t("postCount", { count: project.total })}
                </span>
                {project.overdueCount > 0 && (
                  <Badge variant="outline" className="text-2xs">
                    {t("overdueCount", { count: project.overdueCount })}
                  </Badge>
                )}
              </div>
              <ul className="text-muted-foreground space-y-0.5 text-xs">
                {project.reasons.map((reason) => (
                  <li key={reason.reason}>
                    <span className="text-foreground tabular-nums">
                      {formatter.number(reason.count)}
                    </span>{" "}
                    {reason.reason}
                  </li>
                ))}
              </ul>
            </div>
            {project.overdueCount > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirming(project)}
              >
                <Ban className="size-4" aria-hidden />
                {t("cancelOverdue")}
              </Button>
            )}
          </li>
        ))}
      </ul>

      <AlertDialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open && !isCanceling) setConfirming(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirming
                ? t("confirmTitle", {
                    count: confirming.overdueCount,
                    name: confirming.businessName,
                  })
                : null}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("confirmDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isCanceling}>
              {t("keep")}
            </AlertDialogCancel>
            <AlertDialogAction
              loading={isCanceling}
              onClick={(event) => {
                event.preventDefault();
                void handleCancelOverdue();
              }}
            >
              {t("confirmAction", { count: confirming?.overdueCount ?? 0 })}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
