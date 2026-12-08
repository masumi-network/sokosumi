import { getTranslations } from "next-intl/server";

import { LoadingStatus } from "@/components/loading-status";
import { SokosumiLoader } from "@/components/ui/sokosumi-loader";

export default async function SokoBotLoading() {
  const t = await getTranslations("App.SokoBot");

  return (
    <div className="flex min-h-[60dvh] w-full items-center justify-center">
      {/* The layout's standing region announces it (LoadingStatusRegion). */}
      <LoadingStatus label={t("loading")} />
      <SokosumiLoader size={40} />
    </div>
  );
}
