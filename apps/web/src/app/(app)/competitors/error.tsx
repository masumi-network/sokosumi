"use client";

import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";

/**
 * The page failed to load. Try again calls `retry`, which asks the server for
 * the page again; `reset` only redraws the render that failed.
 */
export default function CompetitorsError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  retry: () => void;
}) {
  const t = useTranslations("App.Competitors");
  const app = useTranslations("App.Error");

  return (
    <ErrorState
      description={t("error.description")}
      error={error}
      onRetry={retry}
      secondaryHref="/"
      secondaryLabel={app("goApp")}
      title={t("error.title")}
    />
  );
}
