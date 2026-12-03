import { getTranslations } from "next-intl/server";
import { WorkspacePageShell } from "@/app/components/workspace-page-shell";
import { SeoWorkspaceSkeleton } from "./components/seo-workspace-skeleton";

export default async function SeoLoading() {
  const t = await getTranslations("App.Seo");
  return (
    <WorkspacePageShell title={t("title")}>
      <SeoWorkspaceSkeleton label={t("loading")} />
    </WorkspacePageShell>
  );
}
