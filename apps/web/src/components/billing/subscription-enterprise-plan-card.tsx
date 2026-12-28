"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { ENTERPRISE_CONTACT_HREF } from "@/lib/constants/enterprise-contact";
import { cn } from "@/lib/utils";

import {
  resolvePlanFeatureItems,
  SubscriptionPlanActionButton,
  SubscriptionPlanFeatureList,
} from "./subscription-plan-presentation";

interface SubscriptionEnterprisePlanCardProps {
  actionLabel?: null | string;
  isCurrent?: boolean;
}

export function SubscriptionEnterprisePlanCard({
  actionLabel,
  isCurrent = false,
}: SubscriptionEnterprisePlanCardProps) {
  const t = useTranslations("App.Subscriptions");
  const featureItems = resolvePlanFeatureItems(
    t.raw("Plans.enterprise.features.items"),
  );
  const resolvedActionLabel = isCurrent
    ? (actionLabel ?? t("currentPlanCta"))
    : null;

  return (
    <Card
      className={cn(
        "flex h-full flex-col",
        isCurrent ? "border-foreground" : undefined,
      )}
    >
      <CardHeader className="space-y-2">
        <CardTitle className="flex items-center justify-between">
          <span>{t("Plans.enterprise.name")}</span>
          {isCurrent ? (
            <span className="text-foreground text-xs font-medium">
              {t("currentPlanBadge")}
            </span>
          ) : null}
        </CardTitle>
        <CardDescription>{t("Plans.enterprise.description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="flex flex-wrap items-baseline gap-x-1.5">
          <span className="text-2xl font-medium md:text-3xl tabular-nums tracking-tight">
            {t("customPrice")}
          </span>
          <span className="text-muted-foreground text-sm">
            {t("pricePerMonth")}
          </span>
        </p>
        <SubscriptionPlanFeatureList
          items={featureItems}
          title={t("Plans.enterprise.features.title")}
        />
      </CardContent>
      <CardFooter className="mt-auto">
        {resolvedActionLabel ? (
          <SubscriptionPlanActionButton
            actionLabel={resolvedActionLabel}
            disabled
            isCurrent={isCurrent}
            isPlanPending={false}
            onPress={() => undefined}
          />
        ) : (
          <Button asChild className="w-full" variant="outline">
            <a href={ENTERPRISE_CONTACT_HREF}>{t("contactUsCta")}</a>
          </Button>
        )}
      </CardFooter>
    </Card>
  );
}
