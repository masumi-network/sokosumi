"use client";

import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";
import { useUnAuthenticatedErrorHandler } from "@/hooks/effects/use-unauthenticated-error-handler";

export default function AdsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("App.Ads");
  const tError = useTranslations("App.Error");
  const { renderIfAuthenticated } = useUnAuthenticatedErrorHandler(error);

  return renderIfAuthenticated(
    <ErrorState
      description={t("error.description")}
      error={error}
      onRetry={reset}
      retryLabel={t("error.retry")}
      secondaryHref="/"
      secondaryLabel={tError("goApp")}
      title={t("error.title")}
    />,
  );
}
