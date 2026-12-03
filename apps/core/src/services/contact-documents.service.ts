import { FileSourceKind } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { fromMarkdown } from "mdast-util-from-markdown";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import type { FileActor } from "@/lib/files/actor";
import { buildAuthorizedResourceSql } from "@/lib/files/evidence-scope";
import { joinExtractedChunks } from "@/lib/files/extraction";

/** At most this many Documents are listed, newest edit first. */
export const CONTACT_DOCUMENTS_LIMIT = 50;

/** Files whose text holds the contact's href, read to find real mentions. */
const CANDIDATE_LIMIT = 200;

/** File names the Document editor opens (`apps/web/src/lib/documents/is-document.ts`). */
const DOCUMENT_NAME_PATTERN = "\\.(md|markdown|txt)$";

/** The link a Document's @ mention writes for a contact. */
export function contactMentionHref(contactId: string): string {
  return `/contacts?contact=${contactId}`;
}

/**
 * Whether Markdown holds an @ mention of the contact: a link to its href
 * whose text starts with `@`. Parsed, not pattern-matched, so a mention
 * inside a code span or a fenced block, a bare URL, or a link without `@`
 * does not count.
 */
export function mentionsContact(markdown: string, contactId: string): boolean {
  const href = contactMentionHref(contactId);
  const walk = (node: MarkdownNode): boolean => {
    if (node.type === "link" && node.url === href) {
      const first = node.children?.[0];
      if (first?.type === "text" && first.value?.startsWith("@")) return true;
    }
    return node.children?.some(walk) ?? false;
  };
  return walk(fromMarkdown(markdown));
}

/** The parts of an mdast node `mentionsContact` reads. */
interface MarkdownNode {
  type: string;
  url?: string;
  value?: string;
  children?: MarkdownNode[];
}

export interface ContactDocument {
  id: string;
  name: string;
  updatedAt: Date;
}

/**
 * Markdown and text files in Files that @ mention one contact.
 *
 * The indexed text of each file's current version narrows the files: the
 * href is shorter than the 240-character chunk overlap, so it always sits
 * whole in one chunk. Those files' chunks are then joined back into their
 * text and parsed (`mentionsContact`), so a long name that spans two chunks
 * still counts and code does not. It follows saves once the indexer has read
 * them. Only files the actor may open are read (`buildAuthorizedResourceSql`).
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
  const candidates = await prisma.$queryRaw<
    (ContactDocument & { versionId: string })[]
  >(PrismaRaw.sql`
    SELECT fr.id, fr."displayName" AS name, fr."updatedAt" AS "updatedAt",
      fv.id AS "versionId"
    FROM ${sharedTable("file_resource")} fr
    JOIN ${sharedTable("file_version")} fv
      ON fv."resourceId" = fr.id AND fv.revision = fr."contentRevision"
    WHERE ${authorized}
      AND fr."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
      AND fr."displayName" ~* ${DOCUMENT_NAME_PATTERN}
      AND EXISTS (
        SELECT 1 FROM ${sharedTable("file_chunk")} fc
        WHERE fc."versionId" = fv.id
          AND strpos(fc.text, ${contactMentionHref(contact.id)}) > 0
      )
    ORDER BY fr."updatedAt" DESC, fr.id DESC
    LIMIT ${CANDIDATE_LIMIT}
  `);
  if (candidates.length === 0) return [];

  const chunks = await prisma.fileChunk.findMany({
    where: { versionId: { in: candidates.map((row) => row.versionId) } },
    orderBy: [{ versionId: "asc" }, { ordinal: "asc" }],
    select: { versionId: true, text: true },
  });
  const byVersion = Map.groupBy(chunks, (chunk) => chunk.versionId);
  return candidates
    .filter((row) =>
      mentionsContact(
        joinExtractedChunks(byVersion.get(row.versionId) ?? []),
        contact.id,
      ),
    )
    .slice(0, CONTACT_DOCUMENTS_LIMIT)
    .map(({ id, name, updatedAt }) => ({ id, name, updatedAt }));
}
