import { getSharedCmoStrategy } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { SharedStrategyView } from "../../../../components/share/shared-strategy-view";
import { anonymousCoreClient } from "../../../../lib/core";
import { shareMetadata } from "../../../../lib/link-preview";

interface ShareStrategyPageProps {
  params: Promise<{ token: string }>;
}

const loadSharedStrategy = cache(async (token: string) => {
  const { data, response } = await getSharedCmoStrategy({
    ...anonymousCoreClient(),
    path: { token },
  });
  if (response && [400, 404, 410, 422].includes(response.status)) return null;
  if (!data) throw new Error("Could not load the shared strategy");
  return data.data;
});

export async function generateMetadata({
  params,
}: ShareStrategyPageProps): Promise<Metadata> {
  const { token } = await params;
  const shared = await loadSharedStrategy(token).catch(() => undefined);
  if (!shared) {
    return {
      title:
        shared === null ? "Strategy not found | CMO.XYZ" : "Strategy | CMO.XYZ",
      robots: { index: false, follow: false },
    };
  }
  const title = `${shared.businessName} marketing strategy | CMO.XYZ`;
  const description = shared.strategy.summary.slice(0, 160);
  return {
    title,
    description,
    robots: { index: false, follow: false },
    ...shareMetadata(title, description),
  };
}

export default async function ShareStrategyPage({
  params,
}: ShareStrategyPageProps) {
  const { token } = await params;
  const shared = await loadSharedStrategy(token);
  if (!shared) notFound();
  return <SharedStrategyView data={shared} />;
}
