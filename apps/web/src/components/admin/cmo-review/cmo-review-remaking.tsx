"use client";

import type { AdminCmoReviewRemake } from "@sokosumi/core-client";
import { Loader2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";

/** Posts sent back to Cuso: they stay in sight until their new version is ready for review. */
export function CmoReviewRemaking({
  remaking,
}: {
  remaking: AdminCmoReviewRemake[];
}) {
  const t = useTranslations("App.Admin.CmoReview");
  const formatter = useFormatter();
  if (remaking.length === 0) return null;

  return (
    <section
      aria-labelledby="cmo-review-remaking-title"
      data-testid="cmo-review-remaking"
      className={HOLDER_CLASS}
    >
      <div className="mb-3 space-y-0.5">
        <h2
          id="cmo-review-remaking-title"
          className="flex items-center gap-2 text-base font-semibold"
        >
          {t("remaking.title")}
          <Badge variant="secondary">{formatter.number(remaking.length)}</Badge>
        </h2>
        <p className="text-muted-foreground text-sm">
          {t("remaking.description")}
        </p>
      </div>
      <ul className="space-y-2">
        {remaking.map((remake) => (
          <li
            key={remake.id}
            className={cn(
              HOLDER_ITEM_CLASS,
              "flex flex-wrap items-center justify-between gap-3 rounded-lg p-3",
            )}
          >
            <div className="min-w-0 space-y-0.5">
              <p className="truncate text-sm font-medium">
                {remake.businessName}
                <span className="text-muted-foreground font-normal">
                  {" "}
                  · {remake.title}
                </span>
              </p>
              <p className="text-muted-foreground text-xs">
                {t(`targets.${remake.target}`)}
                {remake.note ? ` · ${remake.note}` : ""}
                {" · "}
                {remake.requestedBy
                  ? t("remaking.requestedBy", {
                      name: remake.requestedBy.name,
                      time: formatter.dateTime(
                        new Date(remake.requestedAt),
                        "dateTime",
                      ),
                    })
                  : formatter.dateTime(
                      new Date(remake.requestedAt),
                      "dateTime",
                    )}
              </p>
            </div>
            <Badge variant="outline" className="gap-1.5">
              {(remake.job?.active ?? true) && (
                <Loader2
                  className="size-3 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              )}
              {remake.job
                ? t("remaking.job", {
                    step: remake.job.step,
                    status: remake.job.status.toLowerCase(),
                  })
                : t("remaking.waiting")}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}
