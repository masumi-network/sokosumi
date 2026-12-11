import { getSharedCmoStrategy } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { SharedStrategyView } from "../../../../components/share/shared-strategy-view";
import { anonymousCoreClient } from "../../../../lib/core";

interface ShareStrategyPageProps {
  params: Promise<{ token: string }>;
}

async function loadSharedStrategy(token: string) {
  try {
    const { data } = await getSharedCmoStrategy({
      ...anonymousCoreClient(),
      path: { token },
    });
    return data?.data ?? null;
  } catch {
    return null;
  }
}

export async function generateMetadata({
  params,
}: ShareStrategyPageProps): Promise<Metadata> {
  const { token } = await params;
  const shared = await loadSharedStrategy(token);
  if (!shared) {
    return { title: "Strategy not found | CMO.XYZ" };
  }
  return {
    title: `${shared.businessName} marketing strategy | CMO.XYZ`,
    description: shared.strategy.summary.slice(0, 160),
    robots: { index: false, follow: false },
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
