import { getTranslations } from "next-intl/server";

export async function CoworkerLoadError() {
  const t = await getTranslations("App.Admin.Coworkers");

  return <p className="text-destructive text-sm">{t("loadFailed")}</p>;
}
