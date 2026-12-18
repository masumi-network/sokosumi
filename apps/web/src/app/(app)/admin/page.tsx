import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import {
  HOLDER_CLASS,
  HOLDER_ITEM_CLASS,
  HOLDER_ITEM_HOVER_CLASS,
} from "@/components/ui/holder-surface";
import { adminAdEvalsService } from "@/lib/services/admin-ad-evals.service";
import { cn } from "@/lib/utils";
import {
  ADMIN_SECTION_GROUPS,
  type AdminSection,
  type AdminSectionGroup,
  getVisibleAdminSections,
} from "./admin-sections";
import { CmoReviewSummary } from "./cmo-review/cmo-review-summary";
import { SeoAlertSummary } from "./seo-alerts/seo-alert-summary";

export const metadata: Metadata = {
  title: "Admin",
  description: "Internal tools for accounts, billing, catalog, and operations.",
};

function sectionsByGroup(
  sections: AdminSection[],
  group: AdminSectionGroup,
): AdminSection[] {
  return sections.filter((section) => section.group === group);
}

export default async function AdminOverviewPage() {
  const [t, hasAdEvalsAccess] = await Promise.all([
    getTranslations("App.Admin.Overview"),
    adminAdEvalsService.hasAccess(),
  ]);
  const visibleSections = getVisibleAdminSections(hasAdEvalsAccess);

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-10 py-2">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("title")}
          </h1>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>

        {ADMIN_SECTION_GROUPS.map((group) => {
          const sections = sectionsByGroup(visibleSections, group);
          if (sections.length === 0) {
            return null;
          }

          return (
            <section
              key={group}
              className="space-y-3"
              aria-labelledby={`admin-group-${group}`}
            >
              <h2
                id={`admin-group-${group}`}
                className="text-muted-foreground text-sm font-medium"
              >
                {t(`Groups.${group}`)}
              </h2>
              <div className={cn(HOLDER_CLASS, "grid gap-2 sm:grid-cols-2")}>
                {sections.map(({ key, href, Icon }) => (
                  <Link
                    key={key}
                    href={href}
                    className={cn(
                      HOLDER_ITEM_CLASS,
                      HOLDER_ITEM_HOVER_CLASS,
                      "focus-visible:ring-ring flex h-full flex-col gap-1.5 p-4 outline-hidden focus-visible:ring-2 focus-visible:ring-offset-2",
                    )}
                  >
                    <Icon
                      className="text-muted-foreground mb-1 size-5"
                      aria-hidden
                    />
                    <span className="font-semibold leading-snug">
                      {t(`Sections.${key}.title`)}
                    </span>
                    <span className="text-muted-foreground text-sm">
                      {t(`Sections.${key}.description`)}
                    </span>
                    {key === "seoAlerts" && (
                      <Suspense fallback={null}>
                        <SeoAlertSummary />
                      </Suspense>
                    )}
                    {key === "cmoReview" && (
                      <Suspense fallback={null}>
                        <CmoReviewSummary />
                      </Suspense>
                    )}
                  </Link>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}
