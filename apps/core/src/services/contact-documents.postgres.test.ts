import { randomUUID } from "node:crypto";

import {
  FileResourceLifecycle,
  FileSourceKind,
  FileSourceScope,
} from "@sokosumi/database";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import prisma from "@/lib/db/prisma";
import type { FileActor } from "@/lib/files/actor";
import { ensureEvidenceScope } from "@/lib/files/evidence-scope";
import { chunkExtractedText } from "@/lib/files/extraction";
import {
  contactMentionHref,
  listContactDocuments,
} from "@/services/contact-documents.service";
import { writeVersionChunks } from "@/services/file-index.service";

/**
 * The mention lookup is raw SQL over the authorized Files relation, so only a
 * real PostgreSQL can say it matches the right files for the right reader.
 * File bytes come from a map the fixtures fill, in place of Blob storage.
 */
const stored = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/drive-blob", async (original) => ({
  ...(await original<typeof import("@/lib/drive-blob")>()),
  driveRead: async (pathname: string) => {
    const text = stored.get(pathname);
    return text === undefined ? null : { stream: new Response(text).body };
  },
}));

const databaseUrl = process.env.DATABASE_URL;
const enabled =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "true" &&
  databaseUrl?.startsWith("postgres");

const suffix = randomUUID().slice(0, 8);
let ownerId = "";
let outsiderId = "";
let workspaceId = "";
let scopeId = "";
let contactId = "";
let otherContactId = "";

function actorFor(userId: string): FileActor {
  return { userId, organizationId: null, kind: "interactive" };
}

async function seedFile(input: {
  displayName: string;
  text: string;
  ownerUserId?: string;
  /** Leaves the matching text on an older version than the current one. */
  stale?: boolean;
}) {
  const owner = input.ownerUserId ?? ownerId;
  stored.set(`drive/users/${owner}/${input.displayName}`, input.text);
  const resource = await prisma.fileResource.create({
    data: {
      workspaceId,
      sourceKind: FileSourceKind.DRIVE_UPLOAD,
      sourceScope: FileSourceScope.USER,
      sourceId: `drive/users/${owner}/${input.displayName}`,
      ownerUserId: owner,
      displayName: input.displayName,
      normalizedName: input.displayName.toLowerCase(),
      mimeType: "text/markdown",
      sizeBytes: input.text.length,
      lifecycle: FileResourceLifecycle.ACTIVE,
      contentRevision: input.stale ? 2 : 1,
      versions: {
        create: {
          revision: 1,
          objectKey: `drive/users/${owner}/${input.displayName}`,
          mimeType: "text/markdown",
          extractionState: "INDEXED",
          extractionCoverage: 1,
        },
      },
    },
    select: { id: true, versions: { select: { id: true } } },
  });
  await writeVersionChunks({
    versionId: resource.versions[0]!.id,
    evidenceScopeId: scopeId,
    scopeVersion: 1,
    chunks: chunkExtractedText(input.text),
  });
  return resource.id;
}

/** Text where no single chunk holds the whole mention, so only the joined text does. */
function splitAcrossChunks(mention: string): string {
  for (let words = 250; words < 500; words++) {
    const text = `${"word ".repeat(words)}${mention} end.`;
    const chunks = chunkExtractedText(text).map((chunk) => chunk.text);
    if (chunks.length > 1 && !chunks.some((chunk) => chunk.includes(mention)))
      return text;
  }
  throw new Error("no padding splits the mention");
}

describe.skipIf(!enabled)("Documents that mention a contact", () => {
  beforeAll(async () => {
    const [owner, outsider] = await Promise.all(
      ["owner", "outsider"].map((who) =>
        prisma.user.create({
          data: {
            name: `Mentions ${who}`,
            email: `mentions-${who}-${suffix}@example.test`,
            emailVerified: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        }),
      ),
    );
    ownerId = owner!.id;
    outsiderId = outsider!.id;
    workspaceId = (await prisma.workspace.create({ data: { userId: ownerId } }))
      .id;
    scopeId = (
      await ensureEvidenceScope({
        workspaceId,
        sourceKind: FileSourceKind.DRIVE_UPLOAD,
        sourceScope: FileSourceScope.USER,
        sourceId: ownerId,
      })
    ).id;
    contactId = (
      await prisma.contact.create({ data: { workspaceId, name: "Ada" } })
    ).id;
    otherContactId = (
      await prisma.contact.create({ data: { workspaceId, name: "Grace" } })
    ).id;
  });

  afterAll(async () => {
    if (!enabled) return;
    await prisma.fileResource.deleteMany({ where: { workspaceId } });
    await prisma.fileEvidenceScope.deleteMany({ where: { workspaceId } });
    await prisma.contact.deleteMany({ where: { workspaceId } });
    await prisma.workspace.deleteMany({ where: { id: workspaceId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, outsiderId] } },
    });
  });

  it("lists the reader's Documents whose current text links the contact", async () => {
    const mention = `[@Ada](${contactMentionHref(contactId)})`;
    // An older mention behind more than one batch of newer pasted URLs.
    const older = await seedFile({
      displayName: "Older.md",
      text: `Met ${mention}.`,
    });
    for (let i = 0; i < 25; i++)
      await seedFile({
        displayName: `Pasted ${i}.md`,
        text: `See ${contactMentionHref(contactId)}.`,
      });
    const notes = await seedFile({
      displayName: "Investor notes.md",
      // Far past one chunk, so the link sits wherever the chunker cut.
      text: `${"Intro paragraph. ".repeat(400)}\n\nMet ${mention} today.`,
    });
    await seedFile({
      displayName: "Other person.md",
      text: `Met [@Grace](${contactMentionHref(otherContactId)}).`,
    });
    // A name with brackets, escaped the way the editor writes it.
    const board = await seedFile({
      displayName: "Board.md",
      text: `Ask [@Ada \\[CEO\\]](${contactMentionHref(contactId)}) first.`,
    });
    // The bare URL, or a link without @, is not a mention.
    await seedFile({
      displayName: "Pasted link.md",
      text: `See ${contactMentionHref(contactId)} and [Ada](${contactMentionHref(contactId)}).`,
    });
    // Code is not a mention, however it is written.
    await seedFile({
      displayName: "Code.md",
      text: `Write \`${mention}\` to tag.\n\n\`\`\`\n${mention}\n\`\`\``,
    });
    // Indented code at the start: indexing trims it, the stored text does not.
    await seedFile({
      displayName: "Indented.md",
      text: `    ${mention}\n\nAn example of the syntax.`,
    });
    await seedFile({ displayName: "Spreadsheet.csv", text: mention });
    await seedFile({
      displayName: "Old version.md",
      text: mention,
      stale: true,
    });
    await seedFile({
      displayName: "Someone else's.md",
      text: mention,
      ownerUserId: outsiderId,
    });
    // A 300-character name: the mention runs across a chunk boundary.
    const long = await seedFile({
      displayName: "Long name.md",
      text: splitAcrossChunks(
        `[@${"Ada ".repeat(75).trim()}](${contactMentionHref(contactId)})`,
      ),
    });

    const documents = await listContactDocuments({
      workspaceId,
      actor: actorFor(ownerId),
      contactId,
    });
    expect(documents.map((document) => document.id)).toEqual([
      long,
      board,
      notes,
      older,
    ]);
    expect(documents[2]?.name).toBe("Investor notes.md");
  });

  it("answers 404 for a contact outside the workspace", async () => {
    await expect(
      listContactDocuments({
        workspaceId,
        actor: actorFor(ownerId),
        contactId: randomUUID(),
      }),
    ).rejects.toMatchObject({ status: 404 });
  });
});
