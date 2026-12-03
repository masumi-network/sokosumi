import { FileSourceKind } from "@sokosumi/database";
import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable, sharedType } from "@sokosumi/database/sql-tables";
import { fromMarkdown } from "mdast-util-from-markdown";
import { notFound } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { driveRead } from "@/lib/drive-blob";
import type { FileActor } from "@/lib/files/actor";
import { buildAuthorizedResourceSql } from "@/lib/files/evidence-scope";
import { DOCUMENT_MAX_BYTES } from "@/services/file-content.service";

/** At most this many Documents are listed, newest edit first. */
export const CONTACT_DOCUMENTS_LIMIT = 50;

/** Files read per round while looking for real mentions. */
const BATCH_SIZE = 20;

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

interface Candidate extends ContactDocument {
  objectKey: string;
  sizeBytes: number | null;
}

/**
 * Markdown and text files in Files that @ mention one contact, newest edit
 * first, at most `CONTACT_DOCUMENTS_LIMIT`.
 *
 * The indexed text of each file's current version names the candidates: the
 * href is shorter than the 240-character chunk overlap, so it always sits
 * whole in one chunk, and a save shows once the indexer has read it. Each
 * candidate's stored text, with its Markdown whitespace, is then parsed
 * (`mentionsContact`), so code and pasted URLs do not count and a long name
 * does not depend on where the chunks were cut. Candidates are read newest
 * first, `BATCH_SIZE` at a time, until enough match or none are left. Only
 * files the actor may open are read (`buildAuthorizedResourceSql`).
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
  const href = contactMentionHref(contact.id);
  const found: ContactDocument[] = [];
  let after: Candidate | null = null;
  while (found.length < CONTACT_DOCUMENTS_LIMIT) {
    const batch: Candidate[] = await prisma.$queryRaw<
      Candidate[]
    >(PrismaRaw.sql`
      SELECT fr.id, fr."displayName" AS name, fr."updatedAt" AS "updatedAt",
        fv."objectKey" AS "objectKey",
        COALESCE(fv."sizeBytes", fr."sizeBytes")::int AS "sizeBytes"
      FROM ${sharedTable("file_resource")} fr
      JOIN ${sharedTable("file_version")} fv
        ON fv."resourceId" = fr.id AND fv.revision = fr."contentRevision"
      WHERE ${authorized}
        AND fr."sourceKind" = ${FileSourceKind.DRIVE_UPLOAD}::${sharedType("FileSourceKind")}
        AND fr."displayName" ~* ${DOCUMENT_NAME_PATTERN}
        AND EXISTS (
          SELECT 1 FROM ${sharedTable("file_chunk")} fc
          WHERE fc."versionId" = fv.id AND strpos(fc.text, ${href}) > 0
        )
        ${
          after
            ? PrismaRaw.sql`AND (fr."updatedAt", fr.id) < (${after.updatedAt}, ${after.id}::uuid)`
            : PrismaRaw.empty
        }
      ORDER BY fr."updatedAt" DESC, fr.id DESC
      LIMIT ${BATCH_SIZE}
    `);
    const texts = await Promise.all(batch.map(readDocumentText));
    batch.forEach((row, i) => {
      const text = texts[i];
      if (text !== null && mentionsContact(text, contact.id))
        found.push({ id: row.id, name: row.name, updatedAt: row.updatedAt });
    });
    if (batch.length < BATCH_SIZE) break;
    after = batch.at(-1) ?? null;
  }
  return found.slice(0, CONTACT_DOCUMENTS_LIMIT);
}

/** A candidate's stored text, or null when it is too big or cannot be read. */
async function readDocumentText(row: Candidate): Promise<string | null> {
  if ((row.sizeBytes ?? 0) > DOCUMENT_MAX_BYTES) return null;
  const read = await driveRead(row.objectKey, { useCache: false }).catch(
    () => null,
  );
  if (!read) return null;
  return new Response(read.stream).text();
}
