/** Canonical allowlist for user file uploads. */
export const USER_UPLOAD_ALLOWED_CONTENT_TYPES = [
  "application/gzip",
  "application/json",
  "application/msword",
  "application/pdf",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/x-tar",
  "application/zip",
  "audio/m4a",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/webm",
  "image/gif",
  "image/heic",
  "image/jpeg",
  "image/png",
  "image/svg+xml",
  "image/webp",
  "text/csv",
  "text/markdown",
  "text/plain",
  "video/mp4",
  "video/quicktime",
  "video/webm",
] as const;

const USER_UPLOAD_ALLOWED_CONTENT_TYPE_SET = new Set<string>(
  USER_UPLOAD_ALLOWED_CONTENT_TYPES,
);

/** Extension → MIME, only for entries in {@link USER_UPLOAD_ALLOWED_CONTENT_TYPES}. */
const EXTENSION_TO_CONTENT_TYPE = new Map<string, string>([
  ["csv", "text/csv"],
  ["doc", "application/msword"],
  [
    "docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  ["gif", "image/gif"],
  ["gz", "application/gzip"],
  ["heic", "image/heic"],
  ["heif", "image/heic"],
  ["jpe", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["json", "application/json"],
  ["m4a", "audio/m4a"],
  ["markdown", "text/markdown"],
  ["md", "text/markdown"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["mp4", "video/mp4"],
  ["mpga", "audio/mpeg"],
  ["mpeg", "audio/mpeg"],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["ppt", "application/vnd.ms-powerpoint"],
  [
    "pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
  ["qt", "video/quicktime"],
  ["svg", "image/svg+xml"],
  ["tar", "application/x-tar"],
  ["txt", "text/plain"],
  ["wav", "audio/wav"],
  ["weba", "audio/webm"],
  ["webm", "video/webm"],
  ["webp", "image/webp"],
  ["xls", "application/vnd.ms-excel"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["zip", "application/zip"],
]);

/**
 * Text formats kept as `text/plain`, whatever type the client declares.
 * Uploads sit on a public Blob URL, where a file stored as HTML, XML,
 * JavaScript or CSS would run or render for anyone who opens the link; as
 * `text/plain` the browser shows its source. Browsers also name these types
 * unreliably (`.ts` is `video/mp2t`, `.py` is `text/x-python` or empty).
 * Shell, batch and PowerShell scripts stay off the list: they are executables.
 */
const PLAIN_SOURCE_EXTENSIONS = new Set([
  "c",
  "cjs",
  "conf",
  "cpp",
  "cs",
  "css",
  "cts",
  "dart",
  "diff",
  "go",
  "gql",
  "graphql",
  "h",
  "hpp",
  "htm",
  "html",
  "ini",
  "java",
  "js",
  "jsonl",
  "jsx",
  "kt",
  "less",
  "log",
  "lua",
  "mjs",
  "mts",
  "patch",
  "php",
  "proto",
  "py",
  "r",
  "rb",
  "rs",
  "rst",
  "scala",
  "scss",
  "sql",
  "svelte",
  "swift",
  "tex",
  "toml",
  "ts",
  "tsv",
  "tsx",
  "vue",
  "xhtml",
  "xml",
  "xsd",
  "xsl",
  "yaml",
  "yml",
]);

/** Non-standard names browsers report for allowed types (Chrome on macOS: `.m4a` is `audio/x-m4a`). */
const CONTENT_TYPE_ALIASES = new Map<string, string>([
  ["image/jpg", "image/jpeg"],
  ["audio/x-m4a", "audio/m4a"],
  ["audio/x-wav", "audio/wav"],
  ["audio/wave", "audio/wav"],
  ["audio/mp3", "audio/mpeg"],
]);

/**
 * Lowercases, strips parameters, and maps legacy or vendor names (`image/jpg`,
 * `audio/x-m4a`) to their allowed form so checks align with
 * {@link USER_UPLOAD_ALLOWED_CONTENT_TYPES}.
 */
export function normalizeUserUploadContentType(contentType: string): string {
  const base = contentType.trim().split(";")[0]!.trim().toLowerCase();
  return CONTENT_TYPE_ALIASES.get(base) ?? base;
}

function extensionOf(filename: string): string {
  const base = filename.trim().split(/[/\\]/).pop() ?? "";
  const dot = base.lastIndexOf(".");
  return dot < 0 ? "" : base.slice(dot + 1).toLowerCase();
}

/**
 * True for a type a browser runs or lays out as a document when the file is
 * opened: HTML, any XML (SVG and XHTML included), JavaScript and CSS.
 */
export function isActiveContentType(contentType: string): boolean {
  const type = normalizeUserUploadContentType(contentType);
  return (
    type === "text/html" ||
    type === "text/css" ||
    type === "text/xml" ||
    type === "application/xml" ||
    type.endsWith("+xml") ||
    /^(text|application)\/(x-)?(java|ecma|j|live|vb)script(\d+(\.\d+)*)?$/.test(
      type,
    )
  );
}

/**
 * True when `filename` has an extension in `PLAIN_SOURCE_EXTENSIONS`
 * (HTML, XML, JS, CSS, and other source/config formats stored as `text/plain`).
 */
export function isPlainSourceFilename(filename: string): boolean {
  return PLAIN_SOURCE_EXTENSIONS.has(extensionOf(filename));
}

/**
 * Resolves the effective upload content type. A `PLAIN_SOURCE_EXTENSIONS`
 * file name is always `text/plain`. Otherwise an allowed declared type is
 * trusted, and any other declared type (empty, `application/octet-stream`, or a
 * name the list does not know such as `text/x-markdown`) falls back to the file
 * name extension so direct uploads match server + Vercel Blob constraints.
 */
export function resolveUserUploadContentType(
  filename: string,
  declaredContentType: string,
): string | null {
  const extension = extensionOf(filename);
  if (PLAIN_SOURCE_EXTENSIONS.has(extension)) {
    return "text/plain";
  }
  const normalized = normalizeUserUploadContentType(declaredContentType);
  if (USER_UPLOAD_ALLOWED_CONTENT_TYPE_SET.has(normalized)) {
    return normalized;
  }
  const inferred = EXTENSION_TO_CONTENT_TYPE.get(extension) ?? null;
  // Never infer an active type (image/svg+xml) from an unsupported declared type.
  if (
    inferred &&
    isActiveContentType(inferred) &&
    normalized !== "" &&
    normalized !== "application/octet-stream"
  ) {
    return null;
  }
  return inferred;
}
