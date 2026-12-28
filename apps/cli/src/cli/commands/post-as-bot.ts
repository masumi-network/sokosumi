import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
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
  'Usage: sokosumi cmo-review post-as-bot SOKO_BOT_ID ROOM_ID --input-json \'{"content":"...","file":"/abs/path.mp4"}\'';

interface PostAsBotContext {
  client: CoreHttpClient;
  stdout: CommandOutput;
  /** The positionals after `cmo-review post-as-bot`. */
  args: readonly string[];
  options?: CliOptions;
  signal?: AbortSignal;
}

function optionalString(input: Record<string, unknown>, key: string) {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim())
    throw new Error(`"${key}" must be a non-empty string`);
  return value;
}

/**
 * Posts a message as a customer's Soko Bot. A local `file` goes to the bot's
 * Drive first: Core mints a Blob upload, the bytes go straight to Blob (so
 * large videos skip the API's body limit), and finalize returns its file id.
 * Without `operationId`, one is derived from the bot, room and text, so the
 * same message posts once however often it is sent.
 */
export async function runPostAsBot({
  client,
  stdout,
  args,
  options,
  signal,
}: PostAsBotContext): Promise<void> {
  const unknown = Object.keys(options ?? {}).find((name) => !OPTIONS.has(name));
  if (unknown)
    throw new Error(`\`cmo-review post-as-bot\` does not take --${unknown}`);
  const [sokoBotId, roomId, extra] = args;
  if (extra !== undefined) throw new Error(`Unexpected argument: ${extra}`);
  if (!sokoBotId?.trim() || !roomId?.trim()) throw new Error(USAGE);
  const inputJson = option(options, "input-json");
  const inputFile = option(options, "input-file");
  if (inputJson === undefined && inputFile === undefined)
    throw new Error(`--input-json is required. ${USAGE}`);
  const input = await readJsonObject(inputJson, inputFile, "--input");
  const content = optionalString(input, "content");
  if (!content) throw new Error(`"content" is required. ${USAGE}`);
  const path = optionalString(input, "file");
  let fileId = optionalString(input, "fileId");
  if (path && fileId) throw new Error('Give "file" or "fileId", not both');

  const bot = encodeURIComponent(sokoBotId);
  let uploaded: { name: string; size: number } | undefined;
  if (path) {
    const info = await stat(path);
    if (!info.isFile()) throw new Error(`"file" must be a file: ${path}`);
    const name = basename(path);
    const { data } = parseApiResponse<unknown>(
      await client.post(
        `/v1/admin/soko-bots/${bot}/files`,
        {
          filename: name,
          contentType: "application/octet-stream",
          size: info.size,
        },
        signal,
      ),
    );
    const grant = asRecord(data);
    const uploadUrl = nullableString(grant.uploadUrl);
    const pathname = nullableString(grant.pathname);
    const contentType = nullableString(asRecord(grant.headers)["Content-Type"]);
    if (!uploadUrl?.startsWith("https://") || !pathname || !contentType)
      throw new Error("Core returned no upload URL for the file");
    const response = await fetch(uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType, "x-content-type": contentType },
      body: await readFile(path),
      signal,
    });
    if (!response.ok)
      throw new Error(`Blob upload failed with status ${response.status}`);
    const finalized = parseApiResponse<unknown>(
      await client.post(
        `/v1/admin/soko-bots/${bot}/files/finalize`,
        { pathname },
        signal,
      ),
    );
    fileId = nullableString(asRecord(finalized.data).resourceId) ?? undefined;
    if (!fileId) throw new Error("Core returned no file id for the upload");
    uploaded = { name, size: info.size };
  }

  const operationId =
    optionalString(input, "operationId") ??
    `cli-${createHash("sha256")
      .update(JSON.stringify([sokoBotId, roomId, content]))
      .digest("hex")
      .slice(0, 32)}`;
  try {
    const response = await client.post(
      `/v1/admin/soko-bots/${bot}/chats/${encodeURIComponent(roomId)}/messages`,
      {
        operationId,
        content,
        ...(fileId ? { fileId } : {}),
        reason:
          optionalString(input, "reason") ??
          "Posted as the Soko Bot by a platform admin",
      },
      signal,
    );
    writeJson(stdout, response ?? null);
  } catch (error) {
    if (!uploaded) throw error;
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Uploaded ${uploaded.name} as file ${fileId}, but posting failed: ${reason}. Rerun with "fileId":"${fileId}" instead of "file".`,
    );
  }
}
