import {
  closeSync,
  constants as fs,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize } from "node:path";

import type { ChatRuntimeTarget } from "./runtime-credentials.js";

/**
 * The owner's local choices for one chat Coworker, written by
 * `coworkers setup` and read by `runtime serve`. No secrets: the key lives in
 * the OS vault and the model login in the agent home.
 */
export interface ChatRuntimeChoices {
  roomId?: string;
  organizationId?: string;
  /** Where `@agentclientprotocol/codex-acp` is installed (`node_modules` inside). */
  agentDir?: string;
  agentHome?: string;
  cwd?: string;
  inferenceHost?: string;
}

/** The only inference hosts a choices file may name; any other comes from a flag. */
export const CHOICE_INFERENCE_HOSTS = ["api.openai.com", "chatgpt.com"];
const ID_KEYS = ["roomId", "organizationId"] as const;
const PATH_KEYS = ["agentDir", "agentHome", "cwd"] as const;

export function chatRuntimeChoicesPath(
  target: ChatRuntimeTarget,
  homeDir = homedir(),
): string {
  const name = Buffer.from(
    `${target.origin}:${target.network}:${target.coworkerId}`,
    "utf8",
  ).toString("hex");
  return join(homeDir, ".sokosumi", "chat-runtime", `${name}.json`);
}

/** The agent command `runtime serve --acp` runs from an agent folder. */
export function codexAcpCommand(agentDir: string): string {
  return join(agentDir, "node_modules", ".bin", "codex-acp");
}

const uid = () => process.getuid?.();

/** A real directory or file of this user that nobody else can write: no link, no group or other write. */
function privateEntry(path: string, directory: boolean): boolean {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return Boolean(
    stat &&
      (directory ? stat.isDirectory() : stat.isFile()) &&
      (uid() === undefined || stat.uid === uid()) &&
      (stat.mode & (directory ? 0o022 : 0o077)) === 0,
  );
}

/** `~/.sokosumi/chat-runtime` and `~/.sokosumi`. */
function safeFolders(path: string): boolean {
  return (
    privateEntry(dirname(path), true) &&
    privateEntry(dirname(dirname(path)), true)
  );
}

/**
 * The saved choices, or none when there is no file. A file that is a link,
 * another user's, readable by others, for another target, or holding a value
 * outside its shape is refused: it picks the program `runtime serve` runs and
 * what it may read.
 */
export function readChatRuntimeChoices(
  target: ChatRuntimeTarget,
  homeDir?: string,
): ChatRuntimeChoices {
  const path = chatRuntimeChoicesPath(target, homeDir);
  if (!lstatSync(path, { throwIfNoEntry: false })) return {};
  const unsafe = new Error(
    `The saved choices in ${path} are not safe to use. Delete the file and run \`sokosumi coworkers setup\` again.`,
  );
  if (!safeFolders(path) || !privateEntry(path, false)) throw unsafe;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw unsafe;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.origin !== target.origin ||
    parsed.network !== target.network ||
    parsed.coworkerId !== target.coworkerId
  )
    throw unsafe;
  const choices: ChatRuntimeChoices = {};
  for (const key of ID_KEYS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (typeof value !== "string" || !/^[\w-]{1,100}$/u.test(value))
      throw unsafe;
    choices[key] = value;
  }
  for (const key of PATH_KEYS) {
    const value = parsed[key];
    if (value === undefined) continue;
    if (
      typeof value !== "string" ||
      !isAbsolute(value) ||
      normalize(value) !== value ||
      value.includes("\0")
    )
      throw unsafe;
    choices[key] = value;
  }
  const host = parsed.inferenceHost;
  if (host !== undefined) {
    if (typeof host !== "string" || !CHOICE_INFERENCE_HOSTS.includes(host))
      throw unsafe;
    choices.inferenceHost = host;
  }
  return choices;
}

/** Writes a new private file and renames it into place, so a link there is replaced, never followed. */
export function writeChatRuntimeChoices(
  target: ChatRuntimeTarget,
  choices: ChatRuntimeChoices,
  homeDir?: string,
): void {
  const path = chatRuntimeChoicesPath(target, homeDir);
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!safeFolders(path))
    throw new Error(
      `${directory} and its parent must be your own directories that only you can write, not links.`,
    );
  const value: Record<string, string> = {
    origin: target.origin,
    network: target.network,
    coworkerId: target.coworkerId,
  };
  for (const key of [...ID_KEYS, ...PATH_KEYS, "inferenceHost"] as const) {
    const item = choices[key];
    if (item) value[key] = item;
  }
  const temporary = `${path}.${process.pid}.tmp`;
  const fd = openSync(
    temporary,
    fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | fs.O_NOFOLLOW,
    0o600,
  );
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${temporary} is no file`);
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
  } catch (error) {
    closeSync(fd);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(fd);
  renameSync(temporary, path);
}
