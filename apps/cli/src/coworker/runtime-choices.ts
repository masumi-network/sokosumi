import {
  chmodSync,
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
  /** Which ACP adapter `agentDir` holds; a file without it is from before Claude Code: Codex. */
  agent?: ChatAgent;
  /** Where the agent's ACP adapter is installed (`node_modules` inside). */
  agentDir?: string;
  agentHome?: string;
  cwd?: string;
  inferenceHost?: string;
}

export const CHAT_AGENTS = ["codex", "claude-code"] as const;
export type ChatAgent = (typeof CHAT_AGENTS)[number];

/** The pinned ACP adapter each agent runs through, and its executable. */
export const CHAT_AGENT_PACKAGES: Record<
  ChatAgent,
  { spec: string; bin: string }
> = {
  codex: { spec: "@agentclientprotocol/codex-acp@2.16.0", bin: "codex-acp" },
  "claude-code": {
    spec: "@agentclientprotocol/claude-agent-acp@0.118.1",
    bin: "claude-agent-acp",
  },
};

/** The only inference hosts a choices file may name, per agent; any other comes from a flag. */
export const CHOICE_INFERENCE_HOSTS: Record<ChatAgent, string[]> = {
  codex: ["api.openai.com", "chatgpt.com"],
  "claude-code": ["api.anthropic.com"],
};

/**
 * What a Claude Code session opens with: no built-in tool at all (no shell,
 * file, web or subagent tool for the model to call), and settings only from
 * the agent home, never from `--cwd`'s `.claude`. The sandbox still holds the
 * process; this keeps the adapter's default "auto" mode from approving tools.
 */
export const CLAUDE_CODE_SESSION_META = {
  claudeCode: { options: { tools: [], settingSources: ["user"] } },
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
  const agent = parsed.agent ?? "codex";
  if (!CHAT_AGENTS.includes(agent as ChatAgent)) throw unsafe;
  if (parsed.agent !== undefined) choices.agent = agent as ChatAgent;
  const host = parsed.inferenceHost;
  if (host !== undefined) {
    if (
      typeof host !== "string" ||
      !CHOICE_INFERENCE_HOSTS[agent as ChatAgent].includes(host)
    )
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
  for (const key of [
    ...ID_KEYS,
    "agent",
    ...PATH_KEYS,
    "inferenceHost",
  ] as const) {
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

/** Claude Code reads these from its settings' `env`; one dedicated credential each. */
const CLAUDE_CREDENTIAL_ENV = ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"];

function readSettings(path: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

/** Whether the agent home's Claude Code settings hold a model credential. */
export function hasClaudeCredential(settingsPath: string): boolean {
  const env = readSettings(settingsPath).env as
    | Record<string, unknown>
    | undefined;
  return CLAUDE_CREDENTIAL_ENV.some(
    (name) => typeof env?.[name] === "string" && env[name] !== "",
  );
}

/**
 * Puts a Console API key (`sk-ant-api…`) or a `claude setup-token` token
 * (`sk-ant-oat…`) into the agent home's Claude Code settings, readable by
 * this user only, keeping the owner's other settings. False for any other
 * value: nothing is written.
 */
export function saveClaudeCredential(
  settingsPath: string,
  credential: string,
): boolean {
  const kind = /^sk-ant-(api|oat)\d*-[\w-]{16,}$/u.exec(credential)?.[1];
  if (!kind) return false;
  const settings = readSettings(settingsPath);
  const env = { ...(settings.env as Record<string, unknown> | undefined) };
  for (const name of CLAUDE_CREDENTIAL_ENV) delete env[name];
  env[kind === "api" ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN"] =
    credential;
  mkdirSync(dirname(settingsPath), { recursive: true, mode: 0o700 });
  writeFileSync(
    settingsPath,
    `${JSON.stringify({ ...settings, env }, null, 2)}\n`,
    { mode: 0o600 },
  );
  chmodSync(settingsPath, 0o600);
  return true;
}
