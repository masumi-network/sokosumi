import type { AdminCmoVideoFormat } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { CmoVideoFormatsAdmin } from "@/components/admin/cmo-video-formats/cmo-video-formats-admin";
import { requireAdminSession } from "@/lib/auth/admin-access";
import { coreClient } from "@/lib/clients/core.client";

export const instant = false;

export const metadata: Metadata = {
  title: "Video formats",
  description: "Reference short-video formats for CMO.XYZ's short videos",
};

export default async function AdminCmoVideoFormatsPage() {
  const [, t] = await Promise.all([
    requireAdminSession(),
    getTranslations("App.Admin.CmoVideoFormats"),
  ]);

  let formats: AdminCmoVideoFormat[] | null = null;
  try {
    formats = await coreClient.listAdminCmoVideoFormats();
  } catch {
    formats = null;
  }

  return (
    <div className="min-h-full w-full">
      <div className="w-full space-y-6 py-2">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">
            {t("title")}
          </h1>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>
        {formats ? (
          <CmoVideoFormatsAdmin formats={formats} />
        ) : (
          <p className="text-destructive text-sm">{t("loadFailed")}</p>
        )}
      </div>
    </div>
  );
}
