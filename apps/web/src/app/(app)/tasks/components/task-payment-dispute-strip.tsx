"use client";

import {
  TaskPaymentClaimDisputeStatus,
  type TaskPaymentClaimSummary,
} from "@sokosumi/core-client";
import { ShieldCheck } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { requestTaskPaymentClaimDisputeAction } from "@/lib/actions/coworker-grants/action";
import { useLocalizedDateTime } from "@/lib/utils/datetime.client";

interface TaskPaymentDisputeStripProps {
  taskId: string;
  coworkerName: string | null;
  claims: TaskPaymentClaimSummary[];
  canDispute: boolean;
  canPauseCoworker: boolean;
}

export function TaskPaymentDisputeStrip({
  taskId,
  coworkerName,
  claims,
  canDispute,
  canPauseCoworker,
}: TaskPaymentDisputeStripProps) {
  const t = useTranslations("App.Tasks.Detail.DisputeWindow");
  const formatter = useFormatter();
  const { formatDateWithYear } = useLocalizedDateTime();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [activeClaim, setActiveClaim] =
    useState<TaskPaymentClaimSummary | null>(null);
  const [reason, setReason] = useState("");
  const [pauseCoworker, setPauseCoworker] = useState(false);
  const [disputedIds, setDisputedIds] = useState<Set<string>>(() => new Set());
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dialogTitleId = useId();
  const reasonId = useId();
  const pauseId = useId();

  const visibleClaims = claims.filter(
    (claim) =>
      claim.disputeStatus === TaskPaymentClaimDisputeStatus.OPEN_WINDOW ||
      claim.disputeStatus === TaskPaymentClaimDisputeStatus.DISPUTE_REQUESTED ||
      claim.disputeStatus === TaskPaymentClaimDisputeStatus.DISPUTED_REFUNDED,
  );

  if (visibleClaims.length === 0) {
    return null;
  }

  function openDialog(claim: TaskPaymentClaimSummary) {
    setActiveClaim(claim);
    setReason("");
    setPauseCoworker(false);
    dialogRef.current?.showModal();
  }

  function closeDialog() {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.returnValue = "";
    if (dialog.open) {
      dialog.close();
    }
    setActiveClaim(null);
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeClaim) return;
    const claimId = activeClaim.claimId;
    startTransition(async () => {
      const result = await requestTaskPaymentClaimDisputeAction({
        taskId,
        claimId,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
        pauseCoworker: canPauseCoworker ? pauseCoworker : false,
      });
      if (!result.ok) {
        toast.error(t("error"));
        return;
      }
      setDisputedIds((prev) => new Set(prev).add(claimId));
      closeDialog();
      toast.success(t("success"));
      router.refresh();
    });
  }

  return (
    <section aria-label={t("sectionLabel")} className="mt-3 space-y-2">
      {visibleClaims.map((claim) => {
        const isDisputed =
          disputedIds.has(claim.claimId) ||
          claim.disputeStatus ===
            TaskPaymentClaimDisputeStatus.DISPUTE_REQUESTED;
        const isRefunded =
          claim.disputeStatus ===
          TaskPaymentClaimDisputeStatus.DISPUTED_REFUNDED;
        const creditsLabel = formatter.number(claim.credits, {
          maximumFractionDigits: 2,
        });
        const unlockLabel = claim.unlockTime
          ? formatDateWithYear(claim.unlockTime)
          : null;

        return (
          <div
            key={claim.claimId}
            className="bg-background border-border flex flex-col gap-2 rounded-lg border px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <ShieldCheck
                aria-hidden
                className="text-muted-foreground size-4 shrink-0"
              />
              <p className="text-muted-foreground min-w-0 text-xs tabular-nums">
                {isRefunded
                  ? t("refundedLine", {
                      credits: creditsLabel,
                      agentName: claim.agentName ?? t("unknownAgent"),
                    })
                  : isDisputed
                    ? t("disputedLine", {
                        credits: creditsLabel,
                        agentName: claim.agentName ?? t("unknownAgent"),
                      })
                    : unlockLabel
                      ? t("openLineWithDate", {
                          credits: creditsLabel,
                          agentName: claim.agentName ?? t("unknownAgent"),
                          date: unlockLabel,
                        })
                      : t("openLine", {
                          credits: creditsLabel,
                          agentName: claim.agentName ?? t("unknownAgent"),
                        })}
              </p>
            </div>

            {canDispute && claim.canRequestDispute && !isDisputed ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0 self-start sm:self-auto"
                onClick={() => openDialog(claim)}
              >
                {t("requestDispute")}
              </Button>
            ) : null}
          </div>
        );
      })}

      <dialog
        ref={dialogRef}
        aria-labelledby={dialogTitleId}
        onClose={() => {
          if (dialogRef.current) {
            dialogRef.current.returnValue = "";
          }
          setActiveClaim(null);
        }}
        className="native-modal-dialog bg-background text-foreground border-border m-auto w-full max-w-md rounded-xl border p-5 shadow-lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1">
            <h2
              id={dialogTitleId}
              className="text-base font-semibold tracking-tight"
            >
              {t("dialogTitle")}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t("dialogDescription", {
                credits: activeClaim
                  ? formatter.number(activeClaim.credits, {
                      maximumFractionDigits: 2,
                    })
                  : "0",
              })}
            </p>
          </div>

          <label htmlFor={reasonId} className="block space-y-1.5 text-sm">
            <span className="font-medium">{t("reasonLabel")}</span>
            <textarea
              id={reasonId}
              rows={3}
              maxLength={1000}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={t("reasonPlaceholder")}
              className="border-input bg-background placeholder:text-muted-foreground focus-visible:ring-ring w-full rounded-md border px-3 py-2 text-sm outline-none focus-visible:ring-2"
            />
          </label>

          {coworkerName && canPauseCoworker ? (
            <label
              htmlFor={pauseId}
              className="flex cursor-pointer items-center gap-2 text-sm select-none"
            >
              <input
                id={pauseId}
                type="checkbox"
                checked={pauseCoworker}
                onChange={(event) => setPauseCoworker(event.target.checked)}
                className="size-4 rounded"
              />
              <span>{t("alsoPauseCoworker", { coworkerName })}</span>
            </label>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              autoFocus
              onClick={closeDialog}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              variant="destructive"
              size="sm"
              disabled={isPending}
              loading={isPending}
            >
              {t("confirmDispute")}
            </Button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
