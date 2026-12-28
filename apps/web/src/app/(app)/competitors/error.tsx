"use client";

import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";
import { useUnAuthenticatedErrorHandler } from "@/hooks/effects/use-unauthenticated-error-handler";

export default function CompetitorsError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("App.Competitors");
  const tError = useTranslations("App.Error");
  const { renderIfAuthenticated } = useUnAuthenticatedErrorHandler(error);

  return renderIfAuthenticated(
    <ErrorState
      description={t("error.description")}
      error={error}
      onRetry={reset}
      secondaryHref="/"
      secondaryLabel={tError("goApp")}
      title={t("error.title")}
    />,
  );
}
