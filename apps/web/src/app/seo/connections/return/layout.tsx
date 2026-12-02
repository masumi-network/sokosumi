import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ClientMessageBoundary } from "@/i18n/client-message-boundary";
import { GLOBAL_MESSAGE_PATHS } from "@/i18n/message-namespaces";

const CALLBACK_MESSAGE_PATHS = [
  ...GLOBAL_MESSAGE_PATHS,
  "App.Seo.connections",
] as const;

// Outside the (app) group, so the app's "Sokosumi - %s" title template does not reach this tab.
export async function generateMetadata(): Promise<Metadata> {
  const tTitle = await getTranslations("App.Metadata.Title");
  const t = await getTranslations("App.Seo.connections");
  return { title: tTitle("template").replace("%s", t("callbackTitle")) };
}

export default function SeoConnectionReturnLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <ClientMessageBoundary paths={CALLBACK_MESSAGE_PATHS}>
      {children}
    </ClientMessageBoundary>
  );
}
