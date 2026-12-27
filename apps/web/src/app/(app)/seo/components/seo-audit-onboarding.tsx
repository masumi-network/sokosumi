"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
} from "@/components/ui/holder-surface";
import { cn } from "@/lib/utils";
import { seoProjectHref } from "../seo-href";
import { SeoAuditForm } from "./seo-audit-form";
import { SeoOnboardingArt } from "./seo-onboarding-art";
import type { useCreateSeoAudit } from "./use-create-seo-audit";

const SEO_ONBOARDING_TITLE_ID = "seo-onboarding-title";

/** First run: one form to add a page, with the pricing line under it. */
export function SeoAuditOnboarding({
  form,
  projectId,
}: {
  form: ReturnType<typeof useCreateSeoAudit>;
  projectId: string | null;
}) {
  const t = useTranslations("App.Seo.audits");
  return (
    <div className={HOLDER_CLASS}>
      <section
        aria-labelledby={SEO_ONBOARDING_TITLE_ID}
        className={cn(
          HOLDER_ITEM_CLASS,
          "grid overflow-hidden lg:grid-cols-[minmax(0,1fr)_minmax(0,18rem)]",
        )}
      >
        <div className="space-y-6 p-4 sm:p-8">
          <div className="space-y-2">
            <h2 id={SEO_ONBOARDING_TITLE_ID} className="text-lg font-semibold">
              {t(projectId ? "onboarding.titleProject" : "onboarding.title")}
            </h2>
            <p className="text-muted-foreground max-w-prose text-sm">
              {t("onboarding.body")}
            </p>
          </div>
          {/* The dialog's width: the button stays near the fields it submits. */}
          <div className="max-w-lg">
            <SeoAuditForm form={form} />
          </div>
          {projectId ? (
            <div className="flex justify-end">
              <Button variant="outline" asChild>
                <Link href={seoProjectHref(projectId)}>
                  {t("projectWorkspace")}
                </Link>
              </Button>
            </div>
          ) : null}
        </div>
        <div className="bg-quinary border-border hidden items-center justify-center border-s p-8 lg:flex">
          <SeoOnboardingArt />
        </div>
      </section>
    </div>
  );
}
