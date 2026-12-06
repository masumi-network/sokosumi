import { getDriveResourcesById } from "@sokosumi/core-client";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DriveListSkeleton } from "@/app/drive/components/drive-list-skeleton";
import { FileDetailClient } from "@/app/drive/files/[resourceId]/file-detail-client";
import { RecordOpen } from "@/components/record-open";
import { getPrivateCachedSession } from "@/lib/auth/auth.server";
import { createCoreGeneratedClient } from "@/lib/clients/core.client";
import { isDocumentFile } from "@/lib/documents/is-document";

interface FileDetailPageProps {
  params: Promise<{ resourceId: string }>;
}

async function FileDetailContent({ params }: FileDetailPageProps) {
  // Defer before any cookies()/headers()-bound work so PPR shell probing does
  // not soft-reject dynamic APIs while filling this Suspense hole.
  await connection();
  const { resourceId } = await params;
  // A Markdown or text file has one home, the Document. Every link to a file
  // (search, recents, calendar, a pasted URL) comes through here.
  const session = await getPrivateCachedSession();
  const organizationId = session?.session?.activeOrganizationId ?? null;
  const meta = await getDriveResourcesById({
    client: await createCoreGeneratedClient(),
    path: { id: resourceId },
    query: organizationId ? { scope: "org", organizationId } : { scope: "me" },
  }).catch(() => null);
  if (
    meta?.data &&
    isDocumentFile({ displayName: meta.data.data.displayName })
  ) {
    redirect(`/documents/${resourceId}`);
  }
  return (
    <>
      {meta?.data ? (
        <RecordOpen
          kind="file"
          id={resourceId}
          name={meta.data.data.displayName}
          userId={session?.user.id}
          organizationId={organizationId}
        />
      ) : null}
      <FileDetailClient resourceId={resourceId} />
    </>
  );
}

/**
 * The shell reads nothing from the URL: the resource id is handed to a
 * Suspense-wrapped child, so navigating between two files renders the shell
 * instantly instead of blocking on the route params.
 */
export default function FileDetailPage({ params }: FileDetailPageProps) {
  return (
    <Suspense fallback={<DriveListSkeleton viewMode="list" />}>
      <FileDetailContent params={params} />
    </Suspense>
  );
}
