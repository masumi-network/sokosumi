import { PrismaRaw } from "@sokosumi/database/client";
import { sharedTable } from "@sokosumi/database/sql-tables";
import { BlobNotFoundError, BlobPreconditionFailedError } from "@vercel/blob";
import { HTTPException } from "hono/http-exception";

import { conflict, notFound, unprocessableEntity } from "@/helpers/error";
import prisma from "@/lib/db/prisma";
import { drivePut, driveRead, driveReadUrl } from "@/lib/drive-blob";
import type { FileActor } from "@/lib/files/actor";
import { buildAuthorizedResourceSql } from "@/lib/files/evidence-scope";
import { nudgeFileIndexing } from "@/lib/files/in-process-indexer";
import {
  activateDriveUploadResource,
  reserveDriveUploadResource,
} from "@/services/file-catalog.service";

/**
 * A validator that changes when the bytes change, and reveals nothing.
 *
 * This used to be `checksum ?? etag ?? objectKey`. Neither `checksum` nor
 * `etag` has a writer anywhere in the repository, so it was not a fallback
 * chain — it was always the object key, on every response. That was wrong
 * twice over. It put a storage coordinate in a header the web proxy
 * forwards verbatim, contradicting this module's own claim below; and
 * because a re-upload to the same pathname keeps the object key while
 * bumping `contentRevision`, the validator was *identical across content
 * revisions*. Nothing serves a 304 yet, so no stale bytes have been served
 * — but a validator that cannot invalidate is worse than none, because the
 * moment someone adds conditional requests, caches believe it.
 *
 * The resource id is already public (the caller just asked with it) and
 * `contentRevision` is exactly what a new upload moves.
 */
export function entityTagFor(version: {
  resourceId: string;
  contentRevision: number;
}): string {
  return `${version.resourceId}-${version.contentRevision}${CONTENT_TAG_GENERATION}`;
}

/**
 * Bumped when served bytes were wrong for unchanged revisions, so browsers
 * drop what they cached. "-b": text files went out empty (#7071), and the
 * platform answers 304 to the old tag, keeping the empty copy forever.
 */
export const CONTENT_TAG_GENERATION = "-b";

/**
 * Serving the bytes behind a catalog entry.
 *
 * `FileVersion.objectKey` is a storage coordinate and never leaves the
 * server — including in the `ETag`, which is derived instead from the
 * resource id and content revision (see `entityTagFor`). A reader asks for a resource id, this module re-checks that *this*
 * caller may still have it, and only then resolves the coordinate.
 *
 * ## What this does and does not protect
 *
 * It re-authorizes on every request, through the same
 * `buildAuthorizedResourceSql` gate every other Files read uses, so a
 * revoked member stops being served immediately and a deep link stops
 * working for them.
 *
 * It is **not** the only way to reach the bytes. Drive objects live in a
 * *public-access* Vercel Blob store, so anyone already holding a storage URL
 * can fetch it without coming through here — the same caveat the Image Studio
 * proxy records, except that store is private and this one is not.
 *
 * What this route adds is an access-checked way in, and the detail page uses
 * it. It is not the only surface in the product that can expose a storage
 * URL, so the proxy **narrows** the exposure rather than ending it. An
 * earlier version of this comment claimed the product had stopped handing
 * those URLs out and that a reader without access never learns one; that was
 * checked against the running application and is not true, so it is
 * withdrawn rather than softened.
 *
 * Closing the remaining hole means moving the drive store to private access,
 * which is a migration of every existing object and is not this change.
 *
 * A data room's files are the exception: they live in a private store (see
 * `lib/drive-blob.ts`), no storage URL for them works without a server-side
 * token, and this route is the only way to their bytes.
 */

/** Never stream a file larger than this through Core; redirect to a short-lived signed address instead. */
export const FILE_PREVIEW_MAX_BYTES = 25 * 1024 * 1024;
const SIGNED_DOWNLOAD_VALID_MS = 5 * 60 * 1000;

/**
 * Types the browser may render in place, on our own origin.
 *
 * Deliberately a small allowlist rather than a blocklist. Anything absent is
 * still served, but as an attachment, so a stored `.html` or `.svg` cannot
 * execute as a same-origin document no matter what it contains. `nosniff` and
 * a sandbox CSP back this up in the route.
 */
const INLINE_RENDERABLE = new Set([
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export function isInlineRenderable(mimeType: string | null): boolean {
  if (!mimeType) return false;
  return INLINE_RENDERABLE.has(mimeType.split(";")[0].trim().toLowerCase());
}

/**
 * The policy that keeps served bytes from acting like a page of ours.
 *
 * `sandbox` with no tokens gives the response an opaque origin and no
 * scripting. Every content type gets it, including PDF.
 *
 * ## Why PDF is not special-cased any more
 *
 * It was, briefly. A PDF rendered in an `<iframe>` came out as an empty grey
 * box under the strict policy, so this granted `allow-scripts` and then
 * `allow-scripts allow-same-origin` to let Chrome's viewer run — the two
 * together being, in effect, no sandbox at all.
 *
 * It never worked. In a browser where `navigator.pdfViewerEnabled` is true,
 * where the viewer plugin is present, and where the very same URL renders
 * correctly when opened top-level, the sandboxed frame still showed the
 * broken-document icon under both relaxations. So the widening bought
 * nothing demonstrable, and the honest trade was to take it back: user
 * supplied bytes keep the strict policy, and the detail view offers "Open"
 * and "Download" for a PDF rather than an embedded frame that does not
 * render.
 */
export function contentSecurityPolicyFor(_contentType: string): string {
  return "sandbox; default-src 'none'";
}

/**
 * A filename safe to put in a header.
 *
 * Quotes, backslashes, control characters and newlines are what turn a
 * `content-disposition` value into a header-injection or a broken parse, so
 * they are dropped rather than escaped. The `filename*` form carries the
 * real name for anything non-ASCII.
 */
export function contentDispositionFor(
  displayName: string,
  inline: boolean,
): string {
  let ascii = "";
  for (const character of displayName) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    if (character === '"' || character === "\\") continue;
    ascii += code > 0x7e ? "_" : character;
  }
  const fallback = ascii.trim().slice(0, 120) || "file";
  /**
   * Truncate by code point, then encode. Never the other way round.
   *
   * Slicing the percent-encoded string can cut inside a `%XX` escape, and
   * RFC 5987 requires valid pct-encoding — a browser that rejects the
   * parameter falls back to the ASCII `filename`, so a CJK-named file
   * downloads as a row of underscores. An ordinary 94-character Japanese
   * filename was enough to produce `…%8A%E6%9B` and a `URIError` from
   * `decodeURIComponent`.
   *
   * The budget is in encoded bytes because that is what the header
   * carries, so the loop adds code points while the encoding still fits
   * rather than guessing a character count. `[...displayName]` iterates
   * code points, so an astral character is never split into halves of a
   * surrogate pair either.
   */
  let encoded = "";
  // A lone surrogate makes encodeURIComponent throw; U+FFFD stands in.
  for (const character of displayName.toWellFormed()) {
    // RFC 5987 allows none of ' ( ) * unescaped; encodeURIComponent keeps them.
    const next =
      encoded +
      encodeURIComponent(character).replace(
        /['()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      );
    if (next.length > 240) break;
    encoded = next;
  }
  return `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

export interface AuthorizedVersionRow {
  resourceId: string;
  displayName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  objectKey: string;
  contentRevision: number;
}

export interface FileContentStream {
  kind: "stream";
  stream: ReadableStream<Uint8Array>;
  contentType: string;
  size: number | null;
  displayName: string;
  /** Stable per revision, so a browser can revalidate cheaply with a 304. */
  entityTag: string;
  inline: boolean;
  /** Set when the store answered a byte range: the response is then a 206. */
  contentRange: string | null;
}

export interface FileContentRedirect {
  kind: "redirect";
  location: string;
}

export type FileContentResult = FileContentStream | FileContentRedirect;

/** Total object length from `Content-Range: bytes <start>-<end>/<total>`, or null. */
function totalSizeFromContentRange(contentRange: string | null): number | null {
  if (!contentRange) return null;
  const match = /\/(\d+)$/.exec(contentRange.trim());
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isSafeInteger(total) ? total : null;
}

function isRangeNotSatisfiableBlobError(error: unknown): boolean {
  return (
    error instanceof Error &&
    /Failed to fetch blob:\s*416\b/.test(error.message)
  );
}

async function redirectLargeFile(
  objectKey: string,
  download?: boolean,
): Promise<FileContentRedirect> {
  const location = await driveReadUrl(objectKey, SIGNED_DOWNLOAD_VALID_MS, {
    download,
  }).catch((error: unknown) => {
    // Distinct from 404: the entry is real, the store is simply not reachable
    // from this deployment. A caller should retry, not conclude it is gone.
    if (error instanceof HTTPException) throw error;
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  });
  if (!location) throw notFound("File bytes are no longer available");
  return { kind: "redirect", location };
}

/** The current version of one resource this actor may read, or a 404. */
export async function findAuthorizedVersion(input: {
  workspaceId: string;
  actor: FileActor;
  resourceId: string;
}): Promise<AuthorizedVersionRow> {
  const authorized = buildAuthorizedResourceSql({
    workspaceId: input.workspaceId,
    actor: input.actor,
  });

  const rows = await prisma.$queryRaw<AuthorizedVersionRow[]>(PrismaRaw.sql`
    SELECT
      fr.id AS "resourceId",
      fr."displayName",
      COALESCE(fv."mimeType", fr."mimeType") AS "mimeType",
      COALESCE(fv."sizeBytes", fr."sizeBytes") AS "sizeBytes",
      fv."objectKey",
      fr."contentRevision"
    FROM ${sharedTable("file_resource")} fr
    JOIN ${sharedTable("file_version")} fv
      ON fv."resourceId" = fr.id AND fv.revision = fr."contentRevision"
    WHERE ${authorized} AND fr.id::text = ${input.resourceId}
  `);

  const row = rows[0];
  if (!row) throw notFound("File unavailable");
  return row;
}

/**
 * Resolve one authorized resource to its current bytes.
 *
 * Throws `notFound` for both "no such resource" and "not yours", so the
 * answer never confirms a file exists to someone who cannot open it — the
 * same rule the metadata route follows.
 */
export async function openFileContentStream(input: {
  workspaceId: string;
  actor: FileActor;
  resourceId: string;
  /** Force a download even for a type that could render in place. */
  download?: boolean;
  /** The browser's `Range` header, passed through for seeking and media playback. */
  range?: string;
}): Promise<FileContentResult> {
  const row = await findAuthorizedVersion(input);

  return openStoredFileContentStream({
    objectKey: row.objectKey,
    displayName: row.displayName,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    entityTag: entityTagFor(row),
    download: input.download,
    range: input.range,
  });
}

/** Internal storage read after the caller has authorized its canonical resource. */
export async function openStoredFileContentStream(input: {
  objectKey: string;
  displayName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  entityTag: string;
  download?: boolean;
  /** The browser's `Range` header, passed through for seeking and media playback. */
  range?: string;
}): Promise<FileContentResult> {
  if (input.sizeBytes !== null && input.sizeBytes > FILE_PREVIEW_MAX_BYTES) {
    return redirectLargeFile(input.objectKey, input.download);
  }

  // From whichever store holds it: a data room's files are in the private
  // one, and this route is the only way in to them.
  // Text is what a person edits and saves back: a CDN copy of the text from
  // before the last save would be edited as if it were current.
  const read = await driveRead(input.objectKey, {
    range: input.range,
    useCache: !(input.mimeType ?? "").startsWith("text/"),
  }).catch((error: unknown) => {
    // Distinct from 404: the entry is real, the store is simply not reachable
    // from this deployment. A caller should retry, not conclude it is gone.
    if (error instanceof HTTPException) throw error;
    if (input.range && isRangeNotSatisfiableBlobError(error)) {
      throw new HTTPException(416, { message: "Range Not Satisfiable" });
    }
    return null;
  });
  if (!read) throw notFound("File bytes are no longer available");

  const totalSize = totalSizeFromContentRange(read.contentRange);
  if (
    read.size > FILE_PREVIEW_MAX_BYTES ||
    (totalSize !== null && totalSize > FILE_PREVIEW_MAX_BYTES)
  ) {
    await read.stream.cancel();
    return redirectLargeFile(input.objectKey, input.download);
  }

  const contentType =
    input.mimeType ?? read.contentType ?? "application/octet-stream";

  return {
    kind: "stream",
    stream: read.stream,
    contentType,
    size: read.size,
    displayName: input.displayName,
    // Text is edited and saved back, so its tag is the stored object's own:
    // the tag then always names the bytes it came with, even when storage
    // answers with a copy from before the last save.
    entityTag: contentType.startsWith("text/") ? read.etag : input.entityTag,
    inline: !input.download && isInlineRenderable(contentType),
    contentRange: read.contentRange,
  };
}

/** A document is plain text; 5 MB matches what a bot may read whole. */
export const DOCUMENT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Replace the text of a Drive file when the caller still holds its latest
 * revision. A new version of the same resource, as a re-upload is, so tags,
 * shares and the deep link survive.
 */
export async function saveFileText(input: {
  workspaceId: string;
  actor: FileActor;
  scope: "user" | "organization";
  ownerId: string;
  resourceId: string;
  ifMatch: string;
  text: string;
  /** Checks write access to the file's path once its pathname is known. */
  authorizeWrite: (objectKey: string) => Promise<void>;
}): Promise<{ entityTag: string; contentRevision: number; sizeBytes: number }> {
  const row = await findAuthorizedVersion(input);
  await input.authorizeWrite(row.objectKey);
  const mime = row.mimeType ?? "";
  if (!mime.startsWith("text/") || !row.objectKey.startsWith("drive/")) {
    throw unprocessableEntity("Only text files in Files can be edited");
  }
  const sizeBytes = Buffer.byteLength(input.text, "utf8");
  const key = {
    workspaceId: input.workspaceId,
    scope: input.scope,
    ownerId: input.ownerId,
    pathname: row.objectKey,
  };
  // The write itself is the check: storage refuses it unless the object is
  // still the one the caller read. A proxy may have weakened the tag
  // (`W/"…"`) and the header wraps it in quotes.
  const put = await drivePut(row.objectKey, input.text, {
    contentType: mime,
    addRandomSuffix: false,
    allowOverwrite: true,
    ifMatch: input.ifMatch.replace(/^W\//, "").replace(/^"|"$/g, ""),
  }).catch((error: unknown) => {
    if (error instanceof BlobPreconditionFailedError) {
      throw conflict("The file changed since you opened it");
    }
    throw error;
  });
  await reserveDriveUploadResource({
    key,
    displayName: row.displayName,
    mimeType: mime,
    sizeBytes,
  });
  await activateDriveUploadResource({ key, sizeBytes, mimeType: mime });
  nudgeFileIndexing();
  const contentRevision = row.contentRevision + 1;
  return {
    entityTag: put.etag,
    contentRevision,
    sizeBytes,
  };
}
