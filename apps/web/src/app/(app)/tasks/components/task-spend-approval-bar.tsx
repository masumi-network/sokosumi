"use client";

import type { TaskSpendApprovalSummary } from "@sokosumi/core-client";
import { TaskSpendApprovalRail } from "@sokosumi/core-client";
import { ChevronDown, ShieldAlert } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import {
  type CSSProperties,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  approveTaskSpendApprovalAction,
  denyTaskSpendApprovalAction,
} from "@/lib/actions/coworker-grants/action";
import { cn } from "@/lib/utils";

interface TaskSpendApprovalBarProps {
  taskId: string;
  approval: NonNullable<TaskSpendApprovalSummary>;
  canApprove: boolean;
  canDeny?: boolean;
  canRaiseDailyCap: boolean;
}

function formatCreditNumber(
  value: number,
  formatNumber: ReturnType<typeof useFormatter>["number"],
): string {
  return formatNumber(value, { maximumFractionDigits: 2 });
}

export function TaskSpendApprovalBar({
  taskId,
  approval,
  canApprove,
  canDeny = canApprove,
  canRaiseDailyCap,
}: TaskSpendApprovalBarProps) {
  const t = useTranslations("App.Tasks.Detail.SpendApproval");
  const formatter = useFormatter();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [resolvedState, setResolvedState] = useState<
    "approved" | "denied" | null
  >(null);
  const existingDailyCap =
    approval.currentDailyMaxCredits !== null &&
    approval.currentDailyMaxCredits !== undefined
      ? approval.currentDailyMaxCredits
      : null;
  const minimumRaisedDailyCap =
    existingDailyCap !== null ? existingDailyCap + 0.01 : 0.01;
  const [dailyCapInput, setDailyCapInput] = useState<string>(() => {
    const baseDefault = Math.max(
      Math.ceil(approval.quotedCredits * 2),
      approval.suggestedTaskMaxCredits ?? 10,
    );
    const raisedFromExisting =
      existingDailyCap !== null
        ? Math.ceil(existingDailyCap + Math.max(approval.quotedCredits, 1))
        : 0;
    return String(Math.max(baseDefault, raisedFromExisting));
  });
  const popoverId = useId();
  const anchorName = `--spend-approval-${popoverId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const popoverRef = useRef<HTMLDivElement>(null);
  const raiseCapDialogRef = useRef<HTMLDialogElement>(null);
  const raiseCapTitleId = useId();

  if (resolvedState !== null) {
    return null;
  }

  const coworkerName = approval.coworkerName ?? t("unknownCoworker");
  const targetName = approval.agentName ?? t("unknownAgent");
  const quotedLabel = formatCreditNumber(
    approval.quotedCredits,
    formatter.number,
  );
  const suggestedCap = Math.max(
    approval.suggestedTaskMaxCredits ?? 10,
    Math.ceil(approval.quotedCredits * 1.25),
  );
  const suggestedCapLabel = formatCreditNumber(suggestedCap, formatter.number);
  const isMasumi = approval.rail === TaskSpendApprovalRail.MASUMI_PAYMENT;

  function closePopover() {
    popoverRef.current?.hidePopover?.();
  }

  function handleApprove(
    mode: "once" | "auto_approve_task" | "raise_grant_cap",
    extra?: { newTaskMaxCredits?: number; newDailyMaxCredits?: number },
  ) {
    closePopover();
    startTransition(async () => {
      const result = await approveTaskSpendApprovalAction({
        taskId,
        approvalId: approval.id,
        mode,
        ...extra,
      });
      if (!result.ok) {
        toast.error(t("approveError"));
        return;
      }
      setResolvedState("approved");
      toast.success(
        mode === "auto_approve_task"
          ? t("approveAutoSuccess", { credits: suggestedCapLabel })
          : mode === "raise_grant_cap"
            ? t("raiseCapSuccess")
            : t("approveSuccess", { credits: quotedLabel }),
      );
      router.refresh();
    });
  }

  function handleDeny() {
    closePopover();
    startTransition(async () => {
      const result = await denyTaskSpendApprovalAction({
        taskId,
        approvalId: approval.id,
      });
      if (!result.ok) {
        toast.error(t("denyError"));
        return;
      }
      setResolvedState("denied");
      toast.success(t("denySuccess"));
      router.refresh();
    });
  }

  function openRaiseCapDialog() {
    closePopover();
    raiseCapDialogRef.current?.showModal();
  }

  function closeRaiseCapDialog() {
    const dialog = raiseCapDialogRef.current;
    if (!dialog) return;
    dialog.returnValue = "";
    if (dialog.open) {
      dialog.close();
    }
  }

  function handleRaiseCapSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const parsed = Number.parseFloat(dailyCapInput);
    if (
      !Number.isFinite(parsed) ||
      parsed <= 0 ||
      (existingDailyCap !== null && parsed <= existingDailyCap)
    ) {
      toast.error(t("invalidDailyCap"));
      return;
    }
    closeRaiseCapDialog();
    handleApprove("raise_grant_cap", { newDailyMaxCredits: parsed });
  }

  const factLine = isMasumi
    ? t("factLineMasumi", {
        coworkerName,
        credits: quotedLabel,
        agentName: targetName,
      })
    : t("factLineStandard", {
        coworkerName,
        credits: quotedLabel,
        agentName: targetName,
      });

  return (
    <section
      aria-label={t("regionLabel")}
      className="bg-muted border-border mt-4 flex flex-col gap-3 rounded-lg border px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span
          aria-hidden
          className="bg-semantic-warning text-semantic-warning-foreground mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full"
        >
          <ShieldAlert className="size-3.5" />
        </span>
        <div className="min-w-0 space-y-0.5">
          <p className="text-foreground text-sm font-medium text-pretty tabular-nums">
            {factLine}
          </p>
          {approval.overageCredits !== null && approval.overageCredits > 0 ? (
            <p className="text-muted-foreground text-xs tabular-nums">
              {t("overageHint", {
                credits: formatCreditNumber(
                  approval.overageCredits,
                  formatter.number,
                ),
              })}
            </p>
          ) : null}
          {!canApprove ? (
            <p className="text-muted-foreground text-xs">{t("readOnlyHint")}</p>
          ) : null}
        </div>
      </div>

      {canApprove ? (
        <div className="flex shrink-0 items-center">
          <div className="inline-flex items-stretch">
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={isPending}
              loading={isPending}
              className="rounded-r-none tabular-nums"
              onClick={() => handleApprove("once")}
            >
              {t("approveCredits", { credits: quotedLabel })}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={isPending}
              popoverTarget={popoverId}
              aria-label={t("moreOptions")}
              style={{ anchorName } as CSSProperties}
              className="border-border rounded-l-none border-l px-2"
            >
              <ChevronDown className="size-4" aria-hidden />
            </Button>
          </div>

          <div
            ref={popoverRef}
            id={popoverId}
            popover="auto"
            style={{ positionAnchor: anchorName } as CSSProperties}
            className="anchored-dropdown-popover bg-popover text-popover-foreground border-border z-50 min-w-64 gap-0.5 rounded-lg border p-1 shadow-md"
          >
            <button
              type="button"
              disabled={isPending}
              className="hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring rounded-md px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2 tabular-nums"
              onClick={() =>
                handleApprove("auto_approve_task", {
                  newTaskMaxCredits: suggestedCap,
                })
              }
            >
              {t("approveAndAutoSpend", { credits: suggestedCapLabel })}
            </button>
            {canRaiseDailyCap ? (
              <button
                type="button"
                disabled={isPending}
                className="hover:bg-accent hover:text-accent-foreground focus-visible:ring-ring rounded-md px-3 py-2 text-left text-sm transition-colors outline-none focus-visible:ring-2"
                onClick={openRaiseCapDialog}
              >
                {t("raiseDailyCap")}
              </button>
            ) : null}
            <div className="bg-border my-1 h-px" />
            <button
              type="button"
              disabled={isPending}
              className="text-semantic-destructive hover:bg-accent focus-visible:ring-ring rounded-md px-3 py-2 text-left text-sm font-medium transition-colors outline-none focus-visible:ring-2"
              onClick={handleDeny}
            >
              {t("deny")}
            </button>
          </div>
        </div>
      ) : canDeny ? (
        <div className="flex shrink-0 items-center">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isPending}
            loading={isPending}
            onClick={handleDeny}
          >
            {t("deny")}
          </Button>
        </div>
      ) : null}

      <dialog
        ref={raiseCapDialogRef}
        aria-labelledby={raiseCapTitleId}
        onClose={() => {
          if (raiseCapDialogRef.current) {
            raiseCapDialogRef.current.returnValue = "";
          }
        }}
        className={cn(
          "native-modal-dialog bg-background text-foreground border-border m-auto w-full max-w-md rounded-xl border p-5 shadow-lg",
        )}
      >
        <form onSubmit={handleRaiseCapSubmit} className="space-y-4">
          <div className="space-y-1">
            <h2
              id={raiseCapTitleId}
              className="text-base font-semibold tracking-tight"
            >
              {t("raiseCapDialogTitle", { coworkerName })}
            </h2>
            <p className="text-muted-foreground text-sm">
              {t("raiseCapDialogDescription", { credits: quotedLabel })}
            </p>
          </div>
          <label className="block space-y-1.5 text-sm">
            <span className="font-medium">{t("dailyCapLabel")}</span>
            <Input
              type="number"
              inputMode="decimal"
              min={String(minimumRaisedDailyCap)}
              step="any"
              value={dailyCapInput}
              onChange={(event) => setDailyCapInput(event.target.value)}
              required
              className="tabular-nums"
            />
          </label>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              autoFocus
              onClick={closeRaiseCapDialog}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={isPending}
              loading={isPending}
            >
              {t("raiseCapConfirm")}
            </Button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
