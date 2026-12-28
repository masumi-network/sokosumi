"use client";

import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";
import { useUnAuthenticatedErrorHandler } from "@/hooks/effects/use-unauthenticated-error-handler";
import { useErrorCardCopy } from "@/hooks/use-error-card-copy";

export default function SeoError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const tSeo = useTranslations("App.Seo");
  const copy = useErrorCardCopy(error);
  const { renderIfAuthenticated } = useUnAuthenticatedErrorHandler(error);

  return renderIfAuthenticated(
    <ErrorState
      description={copy.description}
      error={error}
      onRetry={reset}
      secondaryHref="/seo"
      secondaryLabel={tSeo("audits.all")}
      title={copy.title}
    />,
  );
}
