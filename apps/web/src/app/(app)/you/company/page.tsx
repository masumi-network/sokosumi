import type { Metadata } from "next";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { MobileStackedMenuSkeleton } from "@/app/components/mobile-stacked-menu/mobile-stacked-menu-skeleton";
import { YouCompanyContent } from "@/app/you/components/you-company-content";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Sidebar.Content.MenuItems");

  return {
    title: t("groups.company"),
  };
}

export default async function YouCompanyPage() {
  await connection();

  return (
    <Suspense fallback={<MobileStackedMenuSkeleton />}>
      <YouCompanyContent />
    </Suspense>
  );
}
