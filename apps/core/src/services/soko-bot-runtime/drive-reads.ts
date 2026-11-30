import { redactSokoBotSensitiveText } from "@sokosumi/soko-bot";
import {
  buildTaskFilePathname,
  clampTaskFileName,
  resolveTaskFileContentType,
} from "@sokosumi/utils";
import { put } from "@vercel/blob";
import prisma from "@/lib/db/prisma";
import { isInDataRoom } from "@/lib/drive-blob";
import {
  FILE_CHUNK_OVERLAP_CHARS,
  FILE_CHUNK_TARGET_CHARS,
  joinExtractedChunks,
} from "@/lib/files/extraction";
import {
  sanitizePersistedValue,
  TOOL_RESULT_MAX_BYTES,
  truncateUtf8,
} from "@/lib/soko-bot/persisted-value";
import { TOOL_RESULT_MAX_CHARS } from "@/lib/soko-bot/tool-result-fit";
import { adoptDriveStoreIfPending } from "@/services/file-backfill.service";
import { downloadBlob } from "@/services/file-index.service";
import { loadLiveResources, searchFiles } from "@/services/file-search.service";
import {
  type AuthorizedSokoBotRuntime,
  SokoBotRuntimeValidationError,
} from "../soko-bot-runtime.service";
import {
  dataRoomRefusal,
  isTextMimeType,
  MAX_DIRECT_READ_BYTES,
  readDriveText,
  readPendingDriveDocument,
} from "./drive-reading";
import { type RuntimeOperations } from "./operations";
import { TASK_TEXT_MAX_CHARS } from "./task-policy";

const PASSAGE_MAX_CHARS = 300;
const PAGE_MAX_BYTES = Math.min(TOOL_RESULT_MAX_BYTES, TOOL_RESULT_MAX_CHARS);

function fitsDrivePage(page: unknown): boolean {
  // Redaction can expand short strings. Both the live and replayed page
  // must fit before either reaches the generic result shortener.
  return (
    Buffer.byteLength(JSON.stringify(page)) <= PAGE_MAX_BYTES &&
    Buffer.byteLength(JSON.stringify(sanitizePersistedValue(page))) <=
      PAGE_MAX_BYTES
  );
}

/** Searches the owner's Drive, or lists its newest files. */
export async function listFiles(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  input: { query?: string; limit?: number; cursor?: string },
) {
  const drive = await runtime.ownerDrive(authorized);
  // Files from before the catalog are adopted on visits, as the Drive
  // search route does; a failure here must not fail the search.
  await adoptDriveStoreIfPending(drive.key);
  const query = input.query?.trim() || null;
  const { items, search } = await searchFiles({
    workspaceId: drive.key.workspaceId,
    actor: drive.actor,
    query,
    filters: {},
    sortBy: query ? "relevance" : "modified",
    sortOrder: "desc",
    cursor: input.cursor ?? null,
    limit: input.limit ?? 20,
  });
  const page = {
    hasMore: search.hasMore,
    nextCursor: search.hasMore ? search.nextCursor : null,
    files: items.map((file) => ({
      id: file.id,
      name: file.displayName,
      type: file.mimeType,
      size: file.sizeBytes,
      updatedAt: file.updatedAt,
      category: file.category?.displayName ?? null,
      tags: file.tags.map((tag) => tag.displayName),
      folder: file.folderPath,
      passage: file.snippet?.text.slice(0, PASSAGE_MAX_CHARS) ?? null,
      extraction: file.extractionState,
    })),
  };
  if (fitsDrivePage(page)) return page;

  // The signed cursor follows every file in this page, including on replay.
  // Keep their IDs in order and shorten the metadata around them.
  const summaries = page.files.map(({ id, name, passage }) => ({
    id,
    name: redactSokoBotSensitiveText(name),
    passage: passage === null ? null : redactSokoBotSensitiveText(passage),
  }));
  const compact = {
    ...page,
    files: summaries,
    note: "File details shortened to fit. Use read_file with a file ID for the text.",
  };
  if (fitsDrivePage(compact)) return compact;

  // At most twenty UUIDs and one cursor remain when the text budget is zero.
  for (let bytes = PASSAGE_MAX_CHARS; ; bytes = Math.floor(bytes / 2)) {
    compact.files = summaries.map(({ id, name, passage }) => ({
      id,
      name: truncateUtf8(name, bytes),
      passage: passage === null ? null : truncateUtf8(passage, bytes),
    }));
    if (bytes === 0 || fitsDrivePage(compact)) return compact;
  }
}

/** The text the catalog extracted from one Drive file. */
/**
 * The text of attached files, appended to a brief or comment. A Coworker
 * works from a Task's text: Hannah saw neither the Task's file list nor
 * the attachment the bot made, and asked three times for the brief.
 */
export async function withInlineFiles(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  text: string,
  fileIds: readonly string[] | undefined,
): Promise<string> {
  let room = TASK_TEXT_MAX_CHARS - text.length;
  const parts = [text];
  for (const fileId of new Set(fileIds ?? [])) {
    if (room < 200) break;
    const file = await runtime
      .readFile(authorized, { fileId })
      .catch(() => null);
    if (!file?.text) continue;
    const header = `\n\n--- ${file.name} ---\n`;
    const body = file.text.slice(0, room - header.length - 40);
    parts.push(
      header +
        body +
        (body.length < file.text.length
          ? "\n[… cut; the full file is attached]"
          : ""),
    );
    room -= header.length + body.length + 40;
  }
  return parts.join("");
}

/**
 * Copies Drive files onto a Task as its inputs. A Coworker reads the Task,
 * not the owner's Files: "review index.html in your Files" left Hannah
 * with nothing to open. Called after the action that proved write access.
 */
export async function attachDriveFiles(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  taskId: string,
  fileIds: readonly string[],
) {
  const drive = await runtime.ownerDrive(authorized);
  const files = await loadLiveResources({
    workspaceId: drive.key.workspaceId,
    actor: drive.actor,
    resourceIds: [...new Set(fileIds)],
  });
  const attached: { fileId: string; name: string }[] = [];
  const skipped: { fileId: string; reason: string }[] = [];
  for (const fileId of new Set(fileIds)) {
    const file = files.find((candidate) => candidate.id === fileId);
    if (!file) {
      skipped.push({
        fileId,
        reason: "not found; use an id from list_files",
      });
      continue;
    }
    if (
      file.sourceKind === "DRIVE_UPLOAD" &&
      (await isInDataRoom(file.sourceId))
    ) {
      skipped.push({ fileId, reason: dataRoomRefusal(file.displayName) });
      continue;
    }
    const name = clampTaskFileName(file.displayName);
    // A page the bot built is attached as its source text: Task files are
    // public blobs, and served as HTML they would run in a reader's browser.
    const contentType =
      resolveTaskFileContentType(name, file.mimeType ?? "") ??
      (isTextMimeType(file.mimeType)
        ? resolveTaskFileContentType(name, "text/plain")
        : null);
    const bytes =
      file.sourceKind === "DRIVE_UPLOAD" && contentType
        ? await downloadBlob(file.sourceId)
        : null;
    if (!bytes || !contentType) {
      skipped.push({
        fileId,
        reason: "this kind of file cannot be attached",
      });
      continue;
    }
    const blob = await put(
      buildTaskFilePathname(taskId, name),
      Buffer.from(bytes),
      { access: "public", contentType, addRandomSuffix: true },
    );
    await prisma.taskFile.upsert({
      where: { taskId_fileUrl: { taskId, fileUrl: blob.url } },
      create: {
        taskId,
        name,
        fileUrl: blob.url,
        mimeType: contentType,
        size: BigInt(bytes.byteLength),
        uploadedBySokoBotId: authorized.turn.sokoBotId,
      },
      update: {},
    });
    attached.push({ fileId, name });
  }
  return { attached, ...(skipped.length ? { skipped } : {}) };
}

/** A CSV as uploaded; extracted search text may not keep its rows intact. */
export async function readCsvFile(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  fileId: string,
) {
  const text = await readDriveText(await runtime.ownerFile(authorized, fileId));
  if (text === null)
    throw new SokoBotRuntimeValidationError(
      `Import reads an uploaded CSV text file of up to ${MAX_DIRECT_READ_BYTES / 1000} KB from the owner's Files; for other files use the Newsletter's Subscribers page`,
    );
  return text;
}

export async function readFile(
  runtime: RuntimeOperations,
  authorized: AuthorizedSokoBotRuntime,
  input: { fileId: string; maxChars?: number },
) {
  const file = await runtime.ownerFile(authorized, input.fileId);
  const limit = input.maxChars ?? 20_000;
  // Enough chunks to fill the limit, and one more to know there is more.
  const needed = Math.ceil(
    limit / (FILE_CHUNK_TARGET_CHARS - FILE_CHUNK_OVERLAP_CHARS),
  );
  const chunks = await prisma.fileChunk.findMany({
    where: {
      version: { resourceId: file.id, revision: file.contentRevision },
    },
    orderBy: { ordinal: "asc" },
    take: needed + 1,
    select: { text: true },
  });
  const document =
    chunks.length === 0 ? await readPendingDriveDocument(file) : null;
  const passages = document?.chunks ?? chunks;
  const extracted = joinExtractedChunks(passages.slice(0, needed));
  const direct = extracted || document ? null : await readDriveText(file);
  const text = extracted || direct || "";
  const partial =
    document?.state === "PARTIAL" ||
    (chunks.length > 0 && file.extractionState === "PARTIAL");
  let note = document?.reason ?? (partial ? file.extractionReason : null);
  if (!note && text && (document || direct))
    note = "Read from the file itself; search has not indexed it yet.";
  if (!note && !text)
    note =
      file.extractionState === "PENDING" || file.extractionState === "RUNNING"
        ? "The file is still being processed; its text is not ready yet."
        : `No text was extracted${file.extractionReason ? ` (${file.extractionReason})` : ""}.`;
  return {
    id: file.id,
    name: file.displayName,
    type: file.mimeType,
    text: text.slice(0, limit),
    truncated: text.length > limit || passages.length > needed || partial,
    ...(note && { note }),
  };
}
