import {
  closeSync,
  constants as fs,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, normalize, resolve } from "node:path";

import type { ChatRuntimeTarget } from "./runtime-credentials.js";

/**
 * The owner's local choices for one chat Coworker, written by
 * `coworkers setup` and read by `runtime serve`. No secrets: the key lives in
 * the OS vault and the model login in the agent home.
 */
export interface ChatRuntimeChoices {
  roomId?: string;
  organizationId?: string;
  /** Which ACP adapter `agentDir` holds; a file without it is from before Claude Code: Codex. */
  agent?: ChatAgent;
  /** Where the agent's ACP adapter is installed (`node_modules` inside). */
  agentDir?: string;
  agentHome?: string;
  cwd?: string;
  inferenceHost?: string;
  /** The agent switched away from: its folders and host come back when it is chosen again. */
  previous?: Pick<
    ChatRuntimeChoices,
    "agentDir" | "agentHome" | "inferenceHost"
  > & { agent: ChatAgent };
}

export const CHAT_AGENTS = ["codex", "claude-code"] as const;
export type ChatAgent = (typeof CHAT_AGENTS)[number];

/** The pinned ACP adapter each agent runs through, and its executable. */
export const CHAT_AGENT_PACKAGES: Record<
  ChatAgent,
  { name: string; version: string; bin: string }
> = {
  codex: {
    name: "@agentclientprotocol/codex-acp",
    version: "2.16.0",
    bin: "codex-acp",
  },
  "claude-code": {
    name: "@agentclientprotocol/claude-agent-acp",
    version: "0.118.1",
    bin: "claude-agent-acp",
  },
};

/** `name@version` for npm. */
export function agentPackageSpec(agent: ChatAgent): string {
  const { name, version } = CHAT_AGENT_PACKAGES[agent];
  return `${name}@${version}`;
}

/** The version of `name` installed in a `node_modules` folder, if any. */
export function installedVersion(
  modules: string,
  name: string,
): string | undefined {
  try {
    const manifest = JSON.parse(
      readFileSync(join(modules, name, "package.json"), "utf8"),
    );
    return manifest?.name === name && typeof manifest.version === "string"
      ? manifest.version
      : undefined;
  } catch {
    return undefined;
  }
}

/** The only inference hosts a choices file may name, per agent; any other comes from a flag. */
export const CHOICE_INFERENCE_HOSTS: Record<ChatAgent, string[]> = {
  codex: ["api.openai.com", "chatgpt.com"],
  "claude-code": ["api.anthropic.com"],
};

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

/** The agent command `runtime serve` runs from an agent folder. */
export function agentAcpCommand(agent: ChatAgent, agentDir: string): string {
  return join(agentDir, "node_modules", ".bin", CHAT_AGENT_PACKAGES[agent].bin);
}

const uid = () => process.getuid?.();

/** A real directory or file of this user that nobody else can write: no link, no group or other write. */
export function privateEntry(path: string, directory: boolean): boolean {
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
  const agentFields = (
    source: Record<string, unknown>,
    agent: ChatAgent,
    keys: readonly ("agentDir" | "agentHome" | "cwd")[],
    into: ChatRuntimeChoices,
  ) => {
    for (const key of keys) {
      const value = source[key];
      if (value === undefined) continue;
      if (
        typeof value !== "string" ||
        !isAbsolute(value) ||
        normalize(value) !== value ||
        value.includes("\0")
      )
        throw unsafe;
      into[key] = value;
    }
    const host = source.inferenceHost;
    if (host !== undefined) {
      if (
        typeof host !== "string" ||
        !CHOICE_INFERENCE_HOSTS[agent].includes(host)
      )
        throw unsafe;
      into.inferenceHost = host;
    }
  };
  const agent = parsed.agent ?? "codex";
  if (!CHAT_AGENTS.includes(agent as ChatAgent)) throw unsafe;
  if (parsed.agent !== undefined) choices.agent = agent as ChatAgent;
  agentFields(parsed, agent as ChatAgent, PATH_KEYS, choices);
  const previous = parsed.previous;
  if (previous !== undefined) {
    const item = previous as Record<string, unknown> | null;
    if (
      !item ||
      typeof item !== "object" ||
      !CHAT_AGENTS.includes(item.agent as ChatAgent)
    )
      throw unsafe;
    const kept = { agent: item.agent as ChatAgent } as NonNullable<
      ChatRuntimeChoices["previous"]
    >;
    agentFields(item, kept.agent, ["agentDir", "agentHome"], kept);
    choices.previous = kept;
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
  const value: Record<string, unknown> = {
    origin: target.origin,
    network: target.network,
    coworkerId: target.coworkerId,
  };
  for (const key of [
    ...ID_KEYS,
    "agent",
    ...PATH_KEYS,
    "inferenceHost",
  ] as const) {
    const item = choices[key];
    if (item) value[key] = item;
  }
  if (choices.previous) value.previous = choices.previous;
  writePrivateFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Writes `content` to a new 0600 file beside `path` (never through a link)
 * and renames it into place, so a link at `path` is replaced, not followed.
 */
export function writePrivateFile(path: string, content: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  const fd = openSync(
    temporary,
    fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | fs.O_NOFOLLOW,
    0o600,
  );
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${temporary} is no file`);
    writeFileSync(fd, content);
  } catch (error) {
    closeSync(fd);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(fd);
  renameSync(temporary, path);
}

/** A path as the file system sees it: links resolved when it exists. */
function canonical(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

/**
 * The file a package's `bin` entry names, if the package has it: what its
 * `.bin` launcher must link to.
 */
export function launcherEntry(
  modules: string,
  name: string,
  bin: string,
): string | undefined {
  try {
    const manifest = JSON.parse(
      readFileSync(join(modules, name, "package.json"), "utf8"),
    );
    const entry =
      typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.[bin];
    return typeof entry === "string" ? join(modules, name, entry) : undefined;
  } catch {
    return undefined;
  }
}

/** Another Coworker whose saved choices use `agentHome`, if any. */
export function coworkerUsingHome(
  target: ChatRuntimeTarget,
  agentHome: string,
  homeDir?: string,
): string | undefined {
  const own = chatRuntimeChoicesPath(target, homeDir);
  const folder = dirname(own);
  if (!lstatSync(folder, { throwIfNoEntry: false })) return undefined;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (path === own || !entry.isFile() || !entry.name.endsWith(".json"))
      continue;
    try {
      const other = JSON.parse(readFileSync(path, "utf8"));
      if (
        typeof other?.agentHome === "string" &&
        canonical(other.agentHome) === canonical(agentHome) &&
        typeof other.coworkerId === "string"
      )
        return other.coworkerId;
    } catch {
      // Not a choices file: nothing to compare.
    }
  }
  return undefined;
}
