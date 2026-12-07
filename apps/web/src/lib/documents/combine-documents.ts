import { safeFileName } from "@/lib/files-archive";
import {
  DriveFileUploadError,
  uploadDriveFile,
} from "@/lib/utils/drive-file-upload.client";

/** All sources together; the editor opens the result in one piece. */
export const COMBINE_DOCUMENTS_MAX_BYTES = 5 * 1024 * 1024;

export type CombineDocumentsErrorKind =
  | "unreadable"
  | "too_large"
  | "mixed_data_room"
  | "duplicate";

/** `fileName` names the source, or for `duplicate` the name already taken. */
export class CombineDocumentsError extends Error {
  constructor(
    readonly kind: CombineDocumentsErrorKind,
    readonly fileName: string | null = null,
  ) {
    super(`Combine failed: ${kind}`);
    this.name = "CombineDocumentsError";
  }
}

/**
 * Each source under its file name as a level-one heading, its own headings
 * one level down so the outline nests. Code blocks stay as written.
 */
export function combinedMarkdown(
  sources: { name: string; text: string }[],
): string {
  return sources
    .map(({ name, text }) => {
      let fence: string | null = null;
      const body = text
        .trim()
        .split("\n")
        .map((line) => {
          const marker = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
          if (marker && (!fence || marker.startsWith(fence)))
            fence = fence ? null : marker;
          else if (!fence && /^#{1,5}\s/.test(line)) return `#${line}`;
          return line;
        })
        .join("\n");
      const title = name.replace(/\.(md|markdown|txt)$/i, "");
      return body ? `# ${title}\n\n${body}\n` : `# ${title}\n`;
    })
    .join("\n");
}

/** `drive/<users|organizations>/<owner>/<folder…>/<name>` */
function parts(pathname: string) {
  const [, kind, owner, ...rest] = pathname.split("/");
  rest.pop();
  return {
    store:
      kind === "organizations"
        ? { scope: "org" as const, organizationId: owner }
        : { scope: "me" as const },
    folder: rest.join("/"),
  };
}

function roomOf(folder: string, roomPaths: readonly string[]) {
  return (
    roomPaths.find(
      (room) => folder === room || folder.startsWith(`${room}/`),
    ) ?? null
  );
}

/**
 * Reads every source, then saves one Markdown file named `name` in the first
 * source's folder and returns its id. Nothing is written when a source
 * cannot be read; the sources never change.
 */
export async function combineDocuments({
  files,
  name,
  roomPaths,
}: {
  files: { pathname: string; name: string }[];
  name: string;
  roomPaths: readonly string[];
}): Promise<string | undefined> {
  const { store, folder } = parts(files[0].pathname);
  // A room's text never lands outside it, and outside text never lands in it.
  const room = roomOf(folder, roomPaths);
  const outsider = files.find(
    (file) => roomOf(parts(file.pathname).folder, roomPaths) !== room,
  );
  if (outsider)
    throw new CombineDocumentsError("mixed_data_room", outsider.name);

  const sources = await Promise.all(
    files.map(async (file) => {
      const response = await fetch(
        `/api/drive/content?${new URLSearchParams({ pathname: file.pathname })}`,
      ).catch(() => null);
      if (!response?.ok)
        throw new CombineDocumentsError("unreadable", file.name);
      return { name: file.name, text: await response.text() };
    }),
  );
  const bytes = sources.reduce(
    (sum, { text }) => sum + new TextEncoder().encode(text).byteLength,
    0,
  );
  if (bytes > COMBINE_DOCUMENTS_MAX_BYTES)
    throw new CombineDocumentsError("too_large");

  const fileName = safeFileName(
    `${name.trim().replace(/\.md$/i, "")}.md`,
    "Combined.md",
  );
  try {
    const result = await uploadDriveFile(
      new File([combinedMarkdown(sources)], fileName, {
        type: "text/markdown",
      }),
      { ...store, ...(folder ? { folder } : {}) },
    );
    return result.resourceId;
  } catch (error) {
    if (error instanceof DriveFileUploadError && error.code === "duplicate")
      throw new CombineDocumentsError("duplicate", fileName);
    throw error;
  }
}
