import { getTranslations } from "next-intl/server";

import { SokosumiLoader } from "@/components/ui/sokosumi-loader";

export default async function SokoBotLoading() {
  const t = await getTranslations("App.SokoBot");

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      role="status"
      className="flex min-h-[60dvh] w-full items-center justify-center"
    >
      <span className="sr-only">{t("loading")}</span>
      <SokosumiLoader size={40} />
    </div>
  );
}
