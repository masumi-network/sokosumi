"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";
import { useUnAuthenticatedErrorHandler } from "@/hooks/effects/use-unauthenticated-error-handler";
import { useErrorCardCopy } from "@/hooks/use-error-card-copy";

export default function CalendarError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useTranslations("App.Error");
  const calendar = useTranslations("App.Calendar");
  const copy = useErrorCardCopy(error);
  const { renderIfAuthenticated } = useUnAuthenticatedErrorHandler(error);

  return renderIfAuthenticated(
    <ErrorState
      description={copy.description}
      error={error}
      onRetry={reset}
      secondaryHref="/"
      secondaryLabel={t("goApp")}
      title={copy.title}
    >
      {/* The column's Manage link mounts with the Calendar; this page loads on its own. */}
      <Link
        className="text-muted-foreground hover:text-foreground inline-flex min-h-6 items-center text-sm underline"
        href="/calendar/connections"
      >
        {calendar("connections.title")}
      </Link>
    </ErrorState>,
  );
}
