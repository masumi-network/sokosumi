"use client";

import { useTranslations } from "next-intl";
import { useSeoConnectionHandoff } from "@/hooks/effects/use-seo-connection-handoff";
import { SeoConnectionCallback } from "./seo-connection-callback";

export default function SeoConnectionReturnPage() {
  const t = useTranslations("App.Seo.connections");
  const context = useSeoConnectionHandoff();
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg flex-col justify-center gap-5 px-6 py-10">
      <h1 className="text-2xl font-semibold">{t("callbackTitle")}</h1>
      {context === undefined ? (
        <>
          <p role="status" className="text-muted-foreground">
            {t("callbackWorking")}
          </p>
          <div
            aria-live="assertive"
            aria-atomic="true"
            className="empty:hidden"
          />
        </>
      ) : (
        <SeoConnectionCallback context={context} />
      )}
    </main>
  );
}
