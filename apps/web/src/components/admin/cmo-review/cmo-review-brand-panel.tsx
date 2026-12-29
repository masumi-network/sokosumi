"use client";

import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";

import { HOLDER_CLASS } from "@/components/ui/holder-surface";
import { fetchAdminCmoReviewBrandAction } from "@/lib/actions/admin-cmo-review/action";
import { cn } from "@/lib/utils";

function Facts({ label, items }: { label: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs font-medium">{label}</p>
      <ul className="list-disc space-y-1 pl-4 text-sm">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

function Fact({ label, text }: { label: string; text: string | null }) {
  if (!text) return null;
  return (
    <div className="space-y-1">
      <p className="text-muted-foreground text-xs font-medium">{label}</p>
      <p className="text-sm whitespace-pre-wrap">{text}</p>
    </div>
  );
}

/** The brand facts a reviewer checks the current post against. */
export function CmoReviewBrandPanel({ projectId }: { projectId: string }) {
  const t = useTranslations("App.Admin.CmoReview.brand");
  const brand = useQuery({
    queryKey: ["admin-cmo-review-brand", projectId],
    queryFn: async () => {
      const result = await fetchAdminCmoReviewBrandAction({
        input: { projectId },
      });
      if (!result.ok) throw new Error(result.error.message ?? undefined);
      return result.value;
    },
    staleTime: 5 * 60_000,
  });

  return (
    <aside
      aria-label={t("title")}
      data-testid="cmo-review-brand-panel"
      className={cn(HOLDER_CLASS, "space-y-4 self-start")}
    >
      <h2 className="text-sm font-semibold">{t("title")}</h2>
      {brand.isPending ? (
        <p className="text-muted-foreground text-sm">{t("loading")}</p>
      ) : brand.isError ? (
        <p className="text-destructive text-sm">{t("loadFailed")}</p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-1">
            <p className="text-sm font-medium">{brand.data.businessName}</p>
            {brand.data.websiteUrl && (
              <a
                href={brand.data.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs underline-offset-2 hover:underline"
              >
                {brand.data.websiteUrl.replace(/^https?:\/\//, "")}
                <ExternalLink className="size-3" aria-hidden />
              </a>
            )}
          </div>
          <div className="space-y-1">
            <p className="text-muted-foreground text-xs font-medium">
              {t("rules")}
            </p>
            {brand.data.rules.length > 0 ? (
              <ul className="list-disc space-y-1 pl-4 text-sm">
                {brand.data.rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground text-sm">{t("rulesEmpty")}</p>
            )}
          </div>
          <Fact label={t("summary")} text={brand.data.summary} />
          <Fact label={t("tone")} text={brand.data.voice.tone} />
          <Facts label={t("do")} items={brand.data.voice.do} />
          <Facts label={t("dont")} items={brand.data.voice.dont} />
          <Facts label={t("neverSay")} items={brand.data.voice.neverSay} />
          {brand.data.strategy && (
            <>
              <Fact
                label={t("month", { month: brand.data.strategy.month })}
                text={brand.data.strategy.summary}
              />
              <Facts label={t("goals")} items={brand.data.strategy.goals} />
            </>
          )}
          <Fact label={t("brief")} text={brand.data.briefing} />
        </div>
      )}
    </aside>
  );
}
