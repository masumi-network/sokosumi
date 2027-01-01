"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useSeoConnectionCallback } from "@/hooks/effects/use-seo-connection-callback";
import type { SeoConnectionCallbackContext } from "@/lib/seo/connection-callback";
import { SEO_CONNECTION_NAMES } from "@/lib/seo/connection-provider";
import { cn } from "@/lib/utils";

export function SeoConnectionCallback({
  context,
}: {
  context: SeoConnectionCallbackContext | null;
}) {
  const t = useTranslations("App.Seo.connections");
  const model = useSeoConnectionCallback(context);
  const provider = SEO_CONNECTION_NAMES[context?.provider ?? "search_console"];
  return (
    <>
      <p
        role="status"
        className={cn(model.busy && "text-muted-foreground", "empty:sr-only")}
      >
        {model.busy
          ? t("callbackWorking", { provider })
          : model.connected
            ? t("callbackDone", { provider })
            : null}
      </p>
      <div aria-live="assertive" aria-atomic="true" className="empty:hidden">
        {model.error ? (
          <p role="alert" className="text-destructive">
            {t(model.error, { provider })}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-3">
        {model.canRetry && context && !context.failed ? (
          <Button
            type="button"
            loading={model.busy}
            onClick={() => {
              void model.complete();
            }}
          >
            {t("resume", { provider })}
          </Button>
        ) : null}
        <Button variant="outline" asChild>
          <Link href={context?.returnPath ?? "/seo"}>{t("returnToAudit")}</Link>
        </Button>
      </div>
    </>
  );
}
