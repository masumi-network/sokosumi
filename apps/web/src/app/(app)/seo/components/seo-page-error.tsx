"use client";

import { RotateCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { seoLoadRecovery } from "@/app/seo/seo-load-error-model";
import { Button } from "@/components/ui/button";
import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { useSeoPageErrorRefresh } from "@/hooks/effects/use-seo-page-error-refresh";
import type { SeoOwner } from "@/lib/seo/owner";
import { SeoEmpty } from "./seo-shared";

export function SeoPageError({
  resetHref,
  listProjectId,
  invalidFilters = false,
  status,
  owner,
  hasSelection = false,
  askPage = false,
  onRetry,
}: {
  resetHref: string;
  listProjectId?: string | null;
  invalidFilters?: boolean;
  status?: number;
  owner?: SeoOwner;
  hasSelection?: boolean;
  /** Load the page again: only the page can find the Audit's workspace and ask to switch. */
  askPage?: boolean;
  onRetry?: () => void;
}) {
  const t = useTranslations("App.Seo");
  const router = useRouter();
  useSeoPageErrorRefresh(askPage, router);
  const model = seoLoadRecovery({
    status,
    listProjectId,
    invalidFilters,
    owner,
    hasSelection,
  });
  return (
    <div role="alert" className={HOLDER_CLASS}>
      <SeoEmpty title={t(model.titleKey)} body={t(model.bodyKey)}>
        <div className="flex flex-wrap justify-center gap-2">
          {model.canRetry ? (
            <Button
              variant="outline"
              onClick={onRetry ?? (() => router.refresh())}
            >
              <RotateCw />
              {t("retry")}
            </Button>
          ) : null}
          {model.allPagesHref ? (
            <Button variant="outline" asChild>
              <Link href={model.allPagesHref}>{t("openAllPages")}</Link>
            </Button>
          ) : null}
          <Button asChild>
            <Link href={resetHref}>
              {t(invalidFilters ? "resetFilters" : "audits.all")}
            </Link>
          </Button>
        </div>
      </SeoEmpty>
    </div>
  );
}
