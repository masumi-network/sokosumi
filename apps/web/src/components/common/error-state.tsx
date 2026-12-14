"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useReportRouteError } from "@/hooks/effects/use-report-route-error";
import { shouldReportRouteError } from "@/lib/sentry/report-route-error";

interface ErrorStateProps {
  error: Error & { digest?: string };
  title: string;
  description: string;
  onRetry: () => void;
  secondaryHref?: string;
  secondaryLabel?: string;
  /** More ways out of the route, under the two buttons. */
  children?: ReactNode;
}

export function ErrorState({
  error,
  title,
  description,
  onRetry,
  secondaryHref,
  secondaryLabel,
  children,
}: ErrorStateProps) {
  const t = useTranslations("App.Error");
  const notified = shouldReportRouteError(error);

  useReportRouteError(error);

  return (
    <div
      className="flex min-h-[80dvh] w-full items-center justify-center px-4"
      data-testid="route-error-state"
    >
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            {/* A route boundary replaces the page, so its title is the page heading. */}
            <h1>{title}</h1>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          <p className="text-muted-foreground">{description}</p>
          {notified ? (
            <p className="text-muted-foreground text-sm">{t("notified")}</p>
          ) : null}
          {error.digest ? (
            <p className="text-muted-foreground text-xs select-all">
              {t("errorId", { errorId: error.digest })}
            </p>
          ) : null}
        </CardContent>
        <CardFooter className="flex flex-col gap-4">
          <Button className="w-full" onClick={onRetry} variant="primary">
            {t("tryAgain")}
          </Button>
          {secondaryHref && secondaryLabel ? (
            <Button asChild className="w-full" variant="secondary">
              <Link href={secondaryHref}>{secondaryLabel}</Link>
            </Button>
          ) : null}
          {children}
        </CardFooter>
      </Card>
    </div>
  );
}
