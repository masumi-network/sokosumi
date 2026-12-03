import { FileSourceKind } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import type { FileActor } from "@/lib/files/actor";
import { buildAuthorizedResourceSql } from "@/lib/files/evidence-scope";

/** At most this many Documents are listed, newest edit first. */
export const CONTACT_DOCUMENTS_LIMIT = 50;

/** File names the Document editor opens (`apps/web/src/lib/documents/is-document.ts`). */
const DOCUMENT_NAME_PATTERN = "\\.(md|markdown|txt)$";

/** The link a Document's @ mention writes for a contact. */
export function contactMentionHref(contactId: string): string {
  return `/contacts?contact=${contactId}`;
}

export interface ContactDocument {
  id: string;
  name: string;
  updatedAt: Date;
}

/**
 * Markdown and text files in Files that link to one contact.
 *
 * Matches the exact mention link in the indexed text of each file's current
 * version, so it follows saves once the indexer has read them. Chunks overlap
 * by more than the link's length, so a link is never split between two.
 * Only files the actor may open are read (`buildAuthorizedResourceSql`).
 */
export async function listContactDocuments(input: {
  workspaceId: string;
  actor: FileActor;
  contactId: string;
}): Promise<ContactDocument[]> {
  const contact = await prisma.contact.findFirst({
    where: { id: input.contactId, workspaceId: input.workspaceId },
    select: { id: true },
  });
  if (!contact) throw notFound("Contact not found");

  const authorized = buildAuthorizedResourceSql({
    workspaceId: input.workspaceId,
    actor: input.actor,
  });
  const needle = contactMentionHref(contact.id);
  return prisma.$queryRaw<ContactDocument[]>(PrismaRaw.sql`
    SELECT fr.id, fr."displayName" AS name, fr."updatedAt" AS "updatedAt"
    FROM ${sharedTable("file_resource")} fr
    WHERE ${authorized}
      AND fr."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
      AND fr."displayName" ~* ${DOCUMENT_NAME_PATTERN}
      AND EXISTS (
        SELECT 1
        FROM ${sharedTable("file_version")} fv
        JOIN ${sharedTable("file_chunk")} fc ON fc."versionId" = fv.id
        WHERE fv."resourceId" = fr.id
          AND fv.revision = fr."contentRevision"
          AND strpos(fc.text, ${needle}) > 0
      )
    ORDER BY fr."updatedAt" DESC, fr.id DESC
    LIMIT ${CONTACT_DOCUMENTS_LIMIT}
  `);
}
