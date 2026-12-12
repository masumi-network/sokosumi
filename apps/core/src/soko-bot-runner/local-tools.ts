import { spawn } from "node:child_process";
import {
  appendFile,
  glob,
  mkdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES } from "@sokosumi/soko-bot";
import { z } from "zod";
import { type ExtractedPageLink, extractPageLinks } from "../lib/site-links";
import { urlsIn } from "../lib/soko-bot/citations";

/**
 * Tools that run inside the sandbox itself. They see only the bot's
 * workspace and the open web; Sokosumi data is reached through Core.
 */

export const WORKSPACE = process.cwd();

const MAX_OUTPUT_CHARS = 30_000;
const DEFAULT_BASH_TIMEOUT_S = 120;
const MAX_FETCH_BYTES = 3_000_000;
const DEFAULT_FETCH_CHARS = 20_000;
const MAX_LIST_ENTRIES = 500;
const MAX_SOURCES = 50;

function clip(text: string, limit = MAX_OUTPUT_CHARS): string {
  return text.length > limit
    ? `${text.slice(0, limit)}\n… [${text.length - limit} more characters]`
    : text;
}

/** Keys the owner allowed in shell commands, by environment variable name. */
let shellSecrets: Record<string, string> = {};

/** A value this short would blank out ordinary words, so it is not hidden. */
const MIN_REDACTED_LENGTH = 6;

/** Sets the keys every shell command gets for this turn (ADR 0074). */
export function setShellSecrets(secrets: Record<string, string>): void {
  shellSecrets = { ...secrets };
}

/**
 * Replaces each key's value with `[secret NAME]`, so a command that prints
 * one, or a file it was written to, does not hand it to the model. Only the
 * value as written: a script that encodes it first gets past this.
 */
export function redactSecrets(text: string): string {
  let redacted = text;
  for (const [name, value] of Object.entries(shellSecrets))
    if (value.length >= MIN_REDACTED_LENGTH)
      redacted = redacted.split(value).join(`[secret ${name}]`);
  return redacted;
}

/** Resolves a workspace path and refuses anything outside the workspace. */
export function workspacePath(relative = "."): string {
  const resolved = path.resolve(WORKSPACE, relative);
  if (resolved !== WORKSPACE && !resolved.startsWith(`${WORKSPACE}${path.sep}`))
    throw new Error("Path is outside the workspace");
  return resolved;
}

/**
 * Where the sandbox says which CAs to trust. Its firewall terminates TLS for
 * Core to add the turn token, so a script without these fails with
 * SELF_SIGNED_CERT_IN_CHAIN (and a bot then turned verification off).
 */
const CA_TRUST_VARIABLES = [
  "NODE_EXTRA_CA_CERTS",
  "NODE_USE_SYSTEM_CA",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "REQUESTS_CA_BUNDLE",
  "CURL_CA_BUNDLE",
] as const;

/**
 * Commands get a plain environment: nothing the runner was started with but
 * the CA trust, plus what the caller passes on purpose (never a secret).
 */
function commandEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const trust = Object.fromEntries(
    CA_TRUST_VARIABLES.flatMap((name) => {
      const value = process.env[name];
      return value ? [[name, value]] : [];
    }),
  );
  return {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    LANG: "C.UTF-8",
    TERM: "dumb",
    ...trust,
    ...extra,
  };
}

export function runCommand(
  input: { command: string; timeoutSeconds?: number },
  env: Record<string, string> = {},
): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  const timeoutMs = (input.timeoutSeconds ?? DEFAULT_BASH_TIMEOUT_S) * 1_000;
  return new Promise((resolve) => {
    // Its own process group: a timeout kills the pipeline bash started, not
    // just bash, whose children would otherwise hold the output open forever.
    const child = spawn("bash", ["-lc", input.command], {
      cwd: WORKSPACE,
      env: commandEnv({ ...shellSecrets, ...env }),
      detached: true,
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }, timeoutMs);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT_CHARS * 2) stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS * 2) stderr += chunk.toString();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        exitCode: code,
        stdout: clip(redactSecrets(stdout)),
        stderr: clip(
          redactSecrets(
            timedOut
              ? `${stderr}\n[killed after ${timeoutMs / 1_000}s]`
              : stderr,
          ),
        ),
      });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ exitCode: null, stdout: "", stderr: error.message });
    });
  });
}

export async function readWorkspaceFile(input: {
  path: string;
  offset?: number;
  limit?: number;
}): Promise<{
  path: string;
  content: string;
  totalChars: number;
  truncated?: boolean;
}> {
  const text = await readFile(workspacePath(input.path), "utf8");
  const offset = input.offset ?? 0;
  const limit = Math.min(input.limit ?? MAX_OUTPUT_CHARS * 2, 200_000);
  const slice = text.slice(offset, offset + limit);
  const truncated = offset > 0 || offset + slice.length < text.length;
  return {
    path: input.path,
    content: redactSecrets(slice),
    totalChars: text.length,
    ...(truncated ? { truncated: true } : {}),
  };
}

/** A workspace file's bytes for upload_file, refused when too big to save. */
export async function readWorkspaceUpload(relative: string): Promise<Buffer> {
  const file = workspacePath(relative);
  const { size } = await stat(file);
  if (size > SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES)
    throw new Error(
      `${relative} is ${(size / 1e6).toFixed(1)} MB; upload_file takes up to ${SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES / 1e6} MB. Re-encode it smaller (lower resolution, -crf 28) and try again.`,
    );
  if (size === 0) throw new Error(`${relative} is empty`);
  return readFile(file);
}

/** Writes downloaded bytes into the workspace, refusing more than the limit. */
export async function saveDownloadToWorkspace(
  relative: string,
  response: Response,
): Promise<{ path: string; bytes: number }> {
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.byteLength > SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES)
    throw new Error(
      `The file is over ${SOKO_BOT_WORKSPACE_UPLOAD_MAX_BYTES / 1e6} MB`,
    );
  const target = workspacePath(relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return { path: relative, bytes: bytes.byteLength };
}

export async function writeWorkspaceFile(input: {
  path: string;
  content: string;
  append?: boolean;
}): Promise<{ path: string; bytes: number }> {
  const target = workspacePath(input.path);
  await mkdir(path.dirname(target), { recursive: true });
  if (input.append) await appendFile(target, input.content);
  else await writeFile(target, input.content);
  return { path: input.path, bytes: Buffer.byteLength(input.content) };
}

export async function listWorkspace(input: {
  path?: string;
  pattern?: string;
}): Promise<{ files: string[]; truncated: boolean }> {
  const root = workspacePath(input.path);
  const files: string[] = [];
  for await (const entry of glob(input.pattern ?? "**/*", {
    cwd: root,
    exclude: (name) => name === "node_modules" || name === ".git",
  })) {
    files.push(path.relative(WORKSPACE, path.join(root, entry)));
    if (files.length >= MAX_LIST_ENTRIES) break;
  }
  return { files: files.sort(), truncated: files.length >= MAX_LIST_ENTRIES };
}

export async function searchWorkspace(input: {
  pattern: string;
  path?: string;
}): Promise<{ matches: string }> {
  const target = workspacePath(input.path);
  return new Promise((resolve) => {
    const child = spawn(
      "grep",
      [
        "-rnIE",
        "--exclude-dir=.git",
        "--exclude-dir=node_modules",
        "-m",
        "50",
        "--",
        input.pattern,
        target,
      ],
      { cwd: WORKSPACE, env: commandEnv(), timeout: 30_000 },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      if (output.length < MAX_OUTPUT_CHARS * 2) output += chunk.toString();
    });
    child.on("close", () => {
      resolve({
        matches:
          clip(redactSecrets(output.split(`${WORKSPACE}/`).join(""))) ||
          "(no matches)",
      });
    });
    child.on("error", (error) => resolve({ matches: error.message }));
  });
}

export function htmlToText(html: string): string {
  return (
    html
      .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      // Last, so "&amp;lt;" stays the literal text "&lt;".
      .replace(/&amp;/g, "&")
      .replace(/[ \t]+/g, " ")
      .replace(/\n\s*\n+/g, "\n\n")
      .trim()
  );
}

const SOCIAL_HOST =
  /^(x\.com|twitter\.com|linkedin\.com|instagram\.com|facebook\.com|youtube\.com|tiktok\.com|github\.com)$/;
const SHARE_PATH = /^\/(intent|share|sharer|shareArticle|sharing)\b/i;

/**
 * The social profiles a page links to. Footers often link them with icons
 * only, so the page's text alone loses them.
 */
export function socialLinks(html: string): string[] {
  const links = new Set<string>();
  for (const [, href = ""] of html.matchAll(
    /<a\b[^>]*\bhref=["']([^"']+)["']/gi,
  )) {
    const url = URL.parse(href.replace(/&amp;/g, "&"));
    const host = url?.hostname.toLowerCase().replace(/^(www|m)\./, "") ?? "";
    const path = url?.pathname.replace(/\/+$/, "") ?? "";
    if (SOCIAL_HOST.test(host) && path && !SHARE_PATH.test(path))
      links.add(`https://${host}${path}`);
  }
  return [...links].slice(0, 20);
}

export async function fetchWebPage(input: {
  url: string;
  maxChars?: number;
}): Promise<{
  url: string;
  status: number;
  contentType: string;
  text: string;
  profiles?: string[];
  links?: ExtractedPageLink[];
}> {
  const url = new URL(input.url);
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error("Only http and https URLs can be fetched");
  const response = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(20_000),
    headers: { "user-agent": "SokoBot/1.0 (+https://sokosumi.com)" },
  });
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let bodyTruncated = false;
  while (reader) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    size += value.byteLength;
    chunks.push(value);
    if (size >= MAX_FETCH_BYTES) {
      bodyTruncated = true;
      await reader.cancel();
      break;
    }
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const contentType = response.headers.get("content-type") ?? "";
  const html = contentType.includes("html");
  const finalUrl = response.url || url.href;
  const profiles = html ? socialLinks(raw) : [];
  const links = html ? extractPageLinks(raw, finalUrl) : [];
  const fullText = html ? htmlToText(raw) : raw;
  const maxChars = input.maxChars ?? DEFAULT_FETCH_CHARS;
  const textTruncated = fullText.length > maxChars;
  return {
    url: finalUrl,
    status: response.status,
    contentType,
    text: clip(fullText, maxChars),
    ...(profiles.length > 0 ? { profiles } : {}),
    ...(links.length > 0 ? { links } : {}),
    ...(bodyTruncated || textTruncated ? { truncated: true } : {}),
  };
}

/**
 * The pages a tool call gives the bot grounds to cite: every result a search
 * returned, and a fetched page only when it loaded with content. Read from the
 * full output, since the audit copy is clipped.
 */
export function citableSources(name: string, output: unknown): string[] {
  if (name === "web_fetch") {
    const page = z
      .object({
        url: z.string(),
        status: z.number().max(399),
        text: z.string().trim().min(1),
      })
      .safeParse(output);
    return page.success ? urlsIn(page.data.url) : [];
  }
  return name === "web_search" ? urlsIn(output).slice(0, MAX_SOURCES) : [];
}

/** One owner setup command may install a CLI; it may not eat the turn. */
const SETUP_COMMAND_TIMEOUT_S = 180;

/**
 * Runs the owner's setup commands in order before the turn starts. Returns
 * a line for the model naming each one that failed, or null when all ran.
 */
export async function runSetupCommands(
  commands: readonly string[],
): Promise<string | null> {
  const failed: string[] = [];
  for (const command of commands) {
    const result = await runCommand({
      command,
      timeoutSeconds: SETUP_COMMAND_TIMEOUT_S,
    });
    if (result.exitCode !== 0)
      failed.push(
        `"${command}" (exit ${result.exitCode ?? "none"}: ${result.stderr.trim().split("\n").at(-1)?.slice(0, 200) ?? ""})`,
      );
  }
  return failed.length
    ? `These setup commands failed before this turn: ${failed.join("; ")}. Tell the owner if the work needs them.`
    : null;
}
