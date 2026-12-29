import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { CoreHttpClient } from "../../api/http-client.js";
import { parseApiResponse } from "../../api/models/api-response.js";
import { asRecord, nullableString } from "../../api/models/parse-helpers.js";
import { type CliOptions, GLOBAL_VALUE_OPTIONS } from "../option-names.js";
import {
  type CommandOutput,
  option,
  readJsonObject,
  writeJson,
} from "./command-helpers.js";

const OPTIONS = new Set<string>([
  ...GLOBAL_VALUE_OPTIONS,
  "json",
  "preprod",
  "input-json",
  "input-file",
]);
const USAGE =
  'Usage: sokosumi cmo-review replace-media POST_ID --input-json \'{"file":"/abs/path.mp4","reason":"..."}\'';

interface ReplaceMediaContext {
  client: CoreHttpClient;
  stdout: CommandOutput;
  /** The positionals after `cmo-review replace-media`. */
  args: readonly string[];
  options?: CliOptions;
  signal?: AbortSignal;
}

/**
 * The upload's name carries a hash of its bytes, so a rerun of the same file
 * finds it in the folder (Core answers without an upload) and never clashes
 * with another file of the same name.
 */
function uploadName(path: string, bytes: Buffer): string {
  const name = basename(path);
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length) || "media";
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 8);
  return `${stem}-${hash}${extension}`;
}

/**
 * Replaces a CMO post's media with a local image or video: Core checks the
 * file against the post's network and mints a Blob upload into the Project's
 * Content Studio folder, the bytes go straight to Blob, then Core puts the
 * file on the post.
 */
export async function runCmoReviewReplaceMedia({
  client,
  stdout,
  args,
  options,
  signal,
}: ReplaceMediaContext): Promise<void> {
  const unknown = Object.keys(options ?? {}).find((name) => !OPTIONS.has(name));
  if (unknown)
    throw new Error(`\`cmo-review replace-media\` does not take --${unknown}`);
  const [postId, extra] = args;
  if (extra !== undefined) throw new Error(`Unexpected argument: ${extra}`);
  if (!postId?.trim()) throw new Error(USAGE);
  const inputJson = option(options, "input-json");
  const inputFile = option(options, "input-file");
  if (inputJson === undefined && inputFile === undefined)
    throw new Error(`--input-json is required. ${USAGE}`);
  const input = await readJsonObject(inputJson, inputFile, "--input");
  const path = input.file;
  if (typeof path !== "string" || !path.trim())
    throw new Error(`"file" is required. ${USAGE}`);
  const reason = input.reason;
  if (reason !== undefined && typeof reason !== "string")
    throw new Error('"reason" must be a string');
  const index = input.index;
  if (index !== undefined && !Number.isInteger(index))
    throw new Error('"index" must be a whole number');

  const info = await stat(path);
  if (!info.isFile()) throw new Error(`"file" must be a file: ${path}`);
  const bytes = await readFile(path);
  const post = encodeURIComponent(postId);
  const { data } = parseApiResponse<unknown>(
    await client.post(
      `/v1/admin/cmo-review/${post}/media/upload`,
      {
        filename: uploadName(path, bytes),
        contentType: "application/octet-stream",
        size: info.size,
      },
      signal,
    ),
  );
  const minted = asRecord(data);
  const pathname = nullableString(minted.pathname);
  if (!pathname) throw new Error("Core returned no path for the upload");
  if (minted.upload !== null) {
    const grant = asRecord(minted.upload);
    const uploadUrl = nullableString(grant.uploadUrl);
    const contentType = nullableString(asRecord(grant.headers)["Content-Type"]);
    if (!uploadUrl?.startsWith("https://") || !contentType)
      throw new Error("Core returned no upload URL for the file");
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType, "x-content-type": contentType },
      body: bytes,
      signal,
    });
    if (!response.ok)
      throw new Error(`Blob upload failed with status ${response.status}`);
  }
  const response = await client.post(
    `/v1/admin/cmo-review/${post}/media`,
    {
      pathname,
      ...(index !== undefined ? { index } : {}),
      ...(reason?.trim() ? { reason } : {}),
    },
    signal,
  );
  writeJson(stdout, response ?? null);
}
