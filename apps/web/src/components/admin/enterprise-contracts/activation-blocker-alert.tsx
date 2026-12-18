"use client";

import type { EnterpriseContractActivationBlocker } from "@sokosumi/core-client";
import { useTranslations } from "next-intl";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

interface ActivationBlockerAlertProps {
  message: string;
  blocker: EnterpriseContractActivationBlocker;
}

export function ActivationBlockerAlert({
  message,
  blocker,
}: ActivationBlockerAlertProps) {
  const t = useTranslations("App.Admin.EnterpriseContracts.Blocker");

  return (
    <Alert variant="destructive">
      <AlertTitle>{t("title")}</AlertTitle>
      <AlertDescription className="space-y-2">
        <p>{message}</p>
        <dl className="grid gap-1 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-medium">{t("subscriptionId")}</dt>
            <dd className="font-mono text-xs">{blocker.subscriptionId}</dd>
          </div>
          <div>
            <dt className="font-medium">{t("stripeSubscription")}</dt>
            <dd className="font-mono text-xs">
              {blocker.stripeSubscriptionId}
            </dd>
          </div>
          <div>
            <dt className="font-medium">{t("plan")}</dt>
            <dd>{blocker.plan}</dd>
          </div>
          <div>
            <dt className="font-medium">{t("scope")}</dt>
            <dd className="capitalize">{blocker.scope}</dd>
          </div>
        </dl>
      </AlertDescription>
    </Alert>
  );
}
