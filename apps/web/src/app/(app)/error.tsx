"use client";

import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";
import { PreprodOutageBanner } from "@/components/network/preprod-outage-banner.client";
import { useCoreNetwork } from "@/contexts/core-network-context";
import { useUnAuthenticatedErrorHandler } from "@/hooks/effects/use-unauthenticated-error-handler";
import { useErrorCardCopy } from "@/hooks/use-error-card-copy";
import { PREPROD } from "@/lib/network/network-choice";

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("App.Error");
  const network = useCoreNetwork();
  const copy = useErrorCardCopy(error);
  const { renderIfAuthenticated } = useUnAuthenticatedErrorHandler(error);

  if (network === PREPROD) {
    return renderIfAuthenticated(<PreprodOutageBanner onRetry={reset} />);
  }

  return renderIfAuthenticated(
    <ErrorState
      description={copy.description}
      error={error}
      onRetry={reset}
      secondaryHref="/"
      secondaryLabel={t("goApp")}
      title={copy.title}
    />,
  );
}
