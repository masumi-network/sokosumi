"use client";

import { useTranslations } from "next-intl";

import { ErrorState } from "@/components/common/error-state";
import { Button } from "@/components/ui/button";
import { useMailboxRetry } from "@/hooks/effects/use-mailbox-retry";
import { useUnAuthenticatedErrorHandler } from "@/hooks/effects/use-unauthenticated-error-handler";
import { useErrorCardCopy } from "@/hooks/use-error-card-copy";
import { shouldReportRouteError } from "@/lib/sentry/report-route-error";

/**
 * A Mailbox page that could not be read. Resend being busy or down is expected
 * (spec "Resend budget") and mostly passes in seconds, so it tries again by
 * itself first; only a failure that stays is reported.
 */
export default function MailboxesError({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const t = useTranslations("App.Mailboxes");
  // An outage of Core itself or an outdated page: the general card knows those.
  const { isUnAuthenticatedError, renderIfAuthenticated } =
    useUnAuthenticatedErrorHandler(error);
  const isOwn = !isUnAuthenticatedError && shouldReportRouteError(error);
  const general = useErrorCardCopy(error);
  const isRetrying = useMailboxRetry(error, retry, isOwn);

  return renderIfAuthenticated(
    isRetrying ? (
      <div className="flex min-h-[60dvh] flex-col items-center justify-center gap-4 text-center">
        <p role="status" className="text-muted-foreground text-sm">
          {t("Error.retrying")}
        </p>
        <Button variant="secondary" size="sm" onClick={retry}>
          {t("Error.retryNow")}
        </Button>
      </div>
    ) : (
      <ErrorState
        error={error}
        title={isOwn ? t("Error.title") : general.title}
        description={isOwn ? t("Error.description") : general.description}
        onRetry={retry}
        secondaryHref="/mailboxes"
        secondaryLabel={t("backToMailboxes")}
      />
    ),
  );
}
