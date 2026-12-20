import { getSharedCmoSeoChanges } from "@sokosumi/core-client";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { SharedSeoChangesView } from "../../../../components/share/shared-seo-changes-view";
import { anonymousCoreClient } from "../../../../lib/core";
import { shareMetadata } from "../../../../lib/link-preview";

interface ShareSeoChangesPageProps {
  params: Promise<{ token: string }>;
}

const loadSharedChanges = cache(async (token: string) => {
  const { data, response } = await getSharedCmoSeoChanges({
    ...anonymousCoreClient(),
    path: { token },
  });
  if (response && [400, 404, 410, 422].includes(response.status)) return null;
  if (!data) throw new Error("Could not load the shared changes");
  return data.data;
});

export async function generateMetadata({
  params,
}: ShareSeoChangesPageProps): Promise<Metadata> {
  const { token } = await params;
  const shared = await loadSharedChanges(token).catch(() => undefined);
  const title = shared
    ? `Website changes for ${shared.businessName} | CMO.XYZ`
    : "Website changes | CMO.XYZ";
  return {
    title,
    robots: { index: false, follow: false },
    ...shareMetadata(title),
  };
}

export default async function ShareSeoChangesPage({
  params,
}: ShareSeoChangesPageProps) {
  const { token } = await params;
  const shared = await loadSharedChanges(token);
  if (!shared) notFound();
  return <SharedSeoChangesView data={shared} />;
}
