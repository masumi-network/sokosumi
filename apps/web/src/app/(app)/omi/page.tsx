import { isOmiBetaUserEmail } from "@sokosumi/utils";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getSession } from "@/lib/auth/auth.server";
import { getServerCoreAppBaseUrl } from "@/lib/clients/utils/core-api-base-url";
import { omiService } from "@/lib/services/omi.service";
import { OmiView } from "./components/omi-view.client";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

// Patrick-only beta page gated dynamically on session email and ?date=.
export const instant = false;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("App.Omi.Metadata");
  return {
    title: t("title"),
    description: t("description"),
  };
}

interface OmiPageProps {
  searchParams: Promise<{ date?: string | string[] }>;
}

export default async function OmiPage({ searchParams }: OmiPageProps) {
  const session = await getSession();
  if (!session || !isOmiBetaUserEmail(session.user.email)) {
    notFound();
  }

  const resolvedSearchParams = await searchParams;
  const rawDate = Array.isArray(resolvedSearchParams.date)
    ? resolvedSearchParams.date[0]
    : resolvedSearchParams.date;
  const requestedDate =
    rawDate && DATE_PATTERN.test(rawDate) ? rawDate : undefined;

  const overview = await omiService.getOverview(requestedDate);
  const webhookEndpointUrl = `${getServerCoreAppBaseUrl()}${overview.webhookPath}?secret=YOUR_OMI_WEBHOOK_SECRET`;

  return (
    <OmiView overview={overview} webhookEndpointUrl={webhookEndpointUrl} />
  );
}
