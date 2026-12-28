import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { DocumentPage } from "@/components/documents/document-page";
import { RecordOpen } from "@/components/record-open";
import { getPrivateCachedSession } from "@/lib/auth/auth.server";
import { getPrivateCachedDocument } from "./_lib/private-cached-document";
import DocumentLoading from "./loading";

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const session = await getPrivateCachedSession();
  const doc = await getPrivateCachedDocument(
    id,
    session?.session?.activeOrganizationId ?? null,
  ).catch(() => null);
  return doc ? { title: doc.resource.displayName } : {};
}

async function DocumentContent({ params }: Props) {
  await connection();
  const { id } = await params;
  const session = await getPrivateCachedSession();
  const organizationId = session?.session?.activeOrganizationId ?? null;
  const doc = await getPrivateCachedDocument(id, organizationId).catch(
    () => null,
  );
  if (!doc) notFound();
  return (
    <>
      <RecordOpen
        kind="document"
        id={id}
        userId={session?.user.id}
        organizationId={organizationId}
      />
      <DocumentPage
        id={id}
        organizationId={organizationId}
        name={doc.resource.displayName}
        pathname={doc.resource.pathname}
        initialText={doc.text}
        initialEtag={doc.etag}
        readOnly={doc.resource.sourceKind !== "DRIVE_UPLOAD"}
      />
    </>
  );
}

/** The shell reads nothing from the URL: the id goes to a Suspense-wrapped child. */
export default function DocumentRoute({ params }: Props) {
  return (
    <Suspense fallback={<DocumentLoading />}>
      <DocumentContent params={params} />
    </Suspense>
  );
}
