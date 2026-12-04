import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

import { CliSection } from "@/app/developer/components/cli-section";
import { DeveloperSectionContentSkeleton } from "@/app/developer/components/developer-loading-view";
import { DeveloperSectionShell } from "@/app/developer/components/developer-section-shell";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Developer.tabs");
  return { title: t("cli") };
}

export default function DeveloperCliPage() {
  return (
    <DeveloperSectionShell>
      <Suspense fallback={<DeveloperSectionContentSkeleton />}>
        <CliSection />
      </Suspense>
    </DeveloperSectionShell>
  );
}
