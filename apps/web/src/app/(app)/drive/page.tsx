import { connection } from "next/server";
import { getTranslations } from "next-intl/server";

import { DrivePageClient } from "@/app/drive/drive-page-client";
import { getDefaultFilesViewMode } from "@/lib/ui-preferences/files-view-mode.server";

export default async function DrivePage() {
  // Defer before cookies()-bound work so PPR shell probing does not
  // soft-reject dynamic APIs while filling this route.
  await connection();
  const [defaultFilesViewMode, t] = await Promise.all([
    getDefaultFilesViewMode(),
    getTranslations("App.Drive"),
  ]);
  return (
    <>
      <h1 className="sr-only">{t("myDrive")}</h1>
      <DrivePageClient defaultFilesViewMode={defaultFilesViewMode} />
    </>
  );
}
