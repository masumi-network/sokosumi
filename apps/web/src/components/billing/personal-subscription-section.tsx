"use client";

import type {
  PaidSubscriptionPlanName,
  SubscriptionPlanName,
} from "@sokosumi/utils";
import { CheckCircle2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useEventListener } from "@/hooks/effects/use-event-listener";
import { useScheduledTimeout } from "@/hooks/effects/use-scheduled-timeout";
import { CommonErrorCode } from "@/lib/actions/errors/error-codes/common";
import { upgradePersonalSubscription } from "@/lib/actions/subscription/action";
import { fireGTMEvent } from "@/lib/gtm-events";

import { SubscriptionFreePlanRow } from "./subscription-free-plan-row";
import { SubscriptionPlanCard } from "./subscription-plan-card";
import {
  type SubscriptionPlanView,
  splitSubscriptionPlans,
} from "./subscription-plan-utils";

interface PersonalSubscriptionSectionProps {
  plans: SubscriptionPlanView[];
  returnPath?: string;
  scheduledCancelDate: Date | null;
  status: "cancel" | "success" | null;
}

export function PersonalSubscriptionSection({
  plans,
  returnPath,
  scheduledCancelDate,
  status,
}: PersonalSubscriptionSectionProps) {
  const t = useTranslations("App.Subscriptions");
  const formatter = useFormatter();
  const router = useRouter();
  const { freePlan, paidPlans } = useMemo(
    () => splitSubscriptionPlans(plans),
    [plans],
  );
  const [pendingPlan, setPendingPlan] = useState<SubscriptionPlanName | null>(
    null,
  );
  const isUpgradingRef = useRef(false);
  const redirectFallbackTimer = useScheduledTimeout();

  function releaseUpgradeLock() {
    redirectFallbackTimer.cancel();
    isUpgradingRef.current = false;
    setPendingPlan(null);
  }

  useEventListener("window", "pageshow", (event) => {
    if (event.persisted) {
      releaseUpgradeLock();
    }
  });

  const statusMessage = status === "cancel" ? t("statusCancel") : null;

  const cancellationDate = useMemo(() => {
    if (!scheduledCancelDate) {
      return null;
    }

    return formatter.dateTime(scheduledCancelDate, {
      day: "numeric",
      month: "short",
      year: "numeric",
    });
  }, [scheduledCancelDate, formatter]);

  const cancellationLabel = useMemo(() => {
    if (!cancellationDate) {
      return null;
    }

    return t("cancelsOnDate", {
      date: cancellationDate,
    });
  }, [cancellationDate, t]);

  async function handlePlanAction(plan: PaidSubscriptionPlanName) {
    if (isUpgradingRef.current) {
      return;
    }

    isUpgradingRef.current = true;
    let redirecting = false;
    setPendingPlan(plan);
    try {
      const result = await upgradePersonalSubscription({
        plan,
        returnPath,
      });

      if (!result.ok) {
        switch (result.error.code) {
          case CommonErrorCode.UNAUTHENTICATED:
            toast.error(t("Errors.unauthenticated"), {
              action: {
                label: t("Errors.unauthenticatedAction"),
                onClick: () => {
                  router.push("/signin");
                },
              },
            });
            break;
          case CommonErrorCode.BAD_INPUT:
            toast.error(t("Errors.badInput"));
            break;
          default:
            toast.error(t("Errors.general"));
            break;
        }
        return;
      }

      if (result.value.mode === "redirect") {
        fireGTMEvent.beginCheckout({ plan });
        window.location.href = result.value.url;
        redirecting = true;
        redirectFallbackTimer.schedule(releaseUpgradeLock, 10_000);
        return;
      }

      toast.success(t("statusSuccess"));
      router.refresh();
    } catch {
      toast.error(t("Errors.general"));
    } finally {
      if (!redirecting) {
        releaseUpgradeLock();
      }
    }
  }

  return (
    <div className="space-y-8">
      {statusMessage ? (
        <div className="bg-muted text-muted-foreground flex items-center gap-2 rounded-md px-4 py-3 text-sm">
          <CheckCircle2 className="size-4" />
          <span>{statusMessage}</span>
        </div>
      ) : null}

      <div className="space-y-4">
        {/* Each card spans three shared rows (header, body, footer), so a
            description that wraps to two lines moves every price down with
            it and the prices stay on one line. */}
        <div className="grid gap-4 md:grid-cols-3 md:*:row-span-3 md:*:grid md:*:grid-rows-subgrid">
          {paidPlans.map((plan) => (
            <SubscriptionPlanCard
              key={plan.name}
              actionLabel={
                plan.isCurrent
                  ? (cancellationLabel ?? t("currentPlanCta"))
                  : t("upgradePlanCta")
              }
              isDisabled={pendingPlan !== null || plan.isCurrent}
              isAnyPlanPending={pendingPlan !== null}
              isPlanPending={pendingPlan === plan.name}
              onAction={handlePlanAction}
              plan={plan}
            />
          ))}
        </div>

        {freePlan ? <SubscriptionFreePlanRow plan={freePlan} /> : null}
      </div>
    </div>
  );
}
