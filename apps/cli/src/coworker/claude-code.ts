import {
  closeSync,
  constants,
  type Dirent,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

import {
  CHAT_AGENT_PACKAGES,
  installedVersion,
  privateEntry,
  writePrivateFile,
} from "./runtime-choices.js";

/** The file in a Claude Code agent home that holds its one model credential. */
export const CLAUDE_CREDENTIAL_FILE = "model-credential.json";

/** The variable Claude Code reads for each credential kind. */
const CREDENTIAL_ENV = {
  api: "ANTHROPIC_API_KEY",
  oat: "CLAUDE_CODE_OAUTH_TOKEN",
} as const;
const CREDENTIAL = /^sk-ant-(api|oat)\d*-[\w-]{16,}$/u;

/**
 * What a Claude Code session opens with. No built-in tool (no shell, file,
 * web or subagent tool), no MCP server from any config file, no hooks, and
 * no permission mode that approves by itself. The turn's home and working
 * folder are generated and empty, so no owner settings, CLAUDE.md, MCP
 * config or plugin reaches the session; these options hold if one did.
 */
export const CLAUDE_CODE_SESSION_META = {
  claudeCode: {
    options: {
      tools: [],
      settingSources: ["user"],
      strictMcpConfig: true,
      allowDangerouslySkipPermissions: false,
      settings: {
        disableAllHooks: true,
        disableAutoMode: "disable",
        permissions: {
          defaultMode: "default",
          disableBypassPermissionsMode: "disable",
        },
      },
    },
  },
};

/**
 * The generated `~/.claude/settings.json` of each turn. The adapter picks the
 * starting permission mode from settings files, not from session options:
 * without this it starts in "auto", where Claude Code approves its own tools.
 */
export const CLAUDE_TURN_SETTINGS = {
  disableAllHooks: true,
  disableAutoMode: "disable",
  permissions: {
    defaultMode: "default",
    disableBypassPermissionsMode: "disable",
  },
};

/** Packages that are or carry Claude Code, under any name npm or pnpm lays them out with. */
const CLAUDE_PACKAGE =
  /^(@anthropic-ai\/claude-(agent-sdk|code)(-.+)?|@agentclientprotocol\/claude-agent-acp|@zed-industries\/claude-(code|agent)-acp)$/u;
const SDK = "@anthropic-ai/claude-agent-sdk";

/**
 * Every package name in a `node_modules` tree: scoped, nested under other
 * packages and in pnpm's `.pnpm` store. Links are named, not followed.
 */
function packageNames(
  nodeModules: string,
  out = new Set<string>(),
  depth = 0,
): Set<string> {
  if (depth > 32) return out;
  let entries: Dirent[];
  try {
    entries = readdirSync(nodeModules, { withFileTypes: true });
  } catch {
    return out;
  }
  const visit = (name: string, dir: string, entry: Dirent) => {
    out.add(name);
    if (entry.isDirectory())
      packageNames(join(dir, "node_modules"), out, depth + 1);
  };
  for (const entry of entries) {
    const path = join(nodeModules, entry.name);
    if (entry.name === ".bin") continue;
    if (entry.name === ".pnpm" && entry.isDirectory()) {
      for (const store of readdirSync(path))
        packageNames(
          store === "node_modules"
            ? join(path, store)
            : join(path, store, "node_modules"),
          out,
          depth + 1,
        );
    } else if (entry.name.startsWith("@") && entry.isDirectory()) {
      for (const scoped of readdirSync(path, { withFileTypes: true }))
        visit(`${entry.name}/${scoped.name}`, join(path, scoped.name), scoped);
    } else visit(entry.name, path, entry);
  }
  return out;
}

/** Where Node resolves a bare package from `file`: the first `node_modules/<name>` up the tree. */
function nodeResolves(file: string, name: string): string | undefined {
  for (const dir of createRequire(file).resolve.paths(name) ?? []) {
    const candidate = join(dir, name);
    if (lstatSync(candidate, { throwIfNoEntry: false })) return candidate;
  }
  return undefined;
}

/**
 * Whether an agent runs Claude Code: its install tree holds a Claude package
 * anywhere, or Node resolves the Claude Agent SDK or Claude Code from the
 * agent file. Any wrapper or layout counts, so a layout this misses as an
 * exact match is refused, not run without Claude Code's rules.
 */
export function carriesClaude(agentFile: string, modules: string): boolean {
  return (
    [...packageNames(modules)].some((name) => CLAUDE_PACKAGE.test(name)) ||
    nodeResolves(agentFile, SDK) !== undefined ||
    nodeResolves(agentFile, "@anthropic-ai/claude-code") !== undefined
  );
}

/**
 * Throws unless `agentFile` is the pinned adapter in npm's flat layout, run
 * with no arguments: its own directory (no link), its pinned version, and
 * the SDK Node resolves from it at the top of the same tree, in the version
 * the adapter pins. Nested npm, pnpm, other adapters and versions, and
 * `--cli` or any other argument are refused.
 */
export function assertPinnedClaude(
  agentFile: string,
  modules: string,
  args: string[],
): void {
  const { name, version } = CHAT_AGENT_PACKAGES["claude-code"];
  const refuse = (why: string) =>
    new Error(
      `Claude Code runs only through ${name}@${version} as \`sokosumi coworkers setup --agent claude-code\` installs it (${why}).`,
    );
  const adapter = join(modules, name);
  if (
    !lstatSync(adapter, { throwIfNoEntry: false })?.isDirectory() ||
    realpathSync.native(adapter) !== adapter ||
    agentFile !== join(adapter, "dist", "index.js")
  )
    throw refuse("another adapter or layout");
  if (installedVersion(modules, name) !== version)
    throw refuse("another version");
  if (args.length) throw refuse("it takes no arguments");
  const sdk = join(modules, SDK);
  const pinned = JSON.parse(readFileSync(join(adapter, "package.json"), "utf8"))
    ?.dependencies?.[SDK];
  if (
    nodeResolves(agentFile, SDK) !== sdk ||
    !lstatSync(sdk).isDirectory() ||
    installedVersion(modules, SDK) !== pinned
  )
    throw refuse("its Claude Agent SDK is not where npm puts it");
}

/** The Coworker a credential is made for: origin, Network and Coworker ID. */
export function credentialOwner(target: {
  origin: string;
  network: string;
  coworkerId: string;
}): string {
  return `${target.origin} ${target.network} ${target.coworkerId}`;
}

/**
 * The model credential in a Claude Code agent home, or undefined when there
 * is none. It must name `owner`, the Coworker it was made for. A file that is
 * a link, another user's, readable by others, in a home others can change,
 * or not one credential of a known shape is refused. The file is opened
 * without following links and checked as opened.
 */
export function readClaudeCredential(
  home: string,
  owner: string,
): { name: string; value: string } | undefined {
  const path = join(home, CLAUDE_CREDENTIAL_FILE);
  const unsafe = new Error(
    `${path} is not safe to use: it must be your own file that only you can read, holding one Anthropic key for this Coworker. Delete it and run \`sokosumi coworkers setup --agent claude-code\` again.`,
  );
  if (!privateEntry(home, true) || !privateEntry(dirname(home), true))
    throw unsafe;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw unsafe;
  }
  let parsed: unknown;
  try {
    const stat = fstatSync(fd);
    const uid = process.getuid?.();
    if (
      !stat.isFile() ||
      (uid !== undefined && stat.uid !== uid) ||
      (stat.mode & 0o077) !== 0
    )
      throw unsafe;
    parsed = JSON.parse(readFileSync(fd, "utf8"));
  } catch {
    throw unsafe;
  } finally {
    closeSync(fd);
  }
  const { coworker, ...rest } =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  const entries = Object.entries(rest);
  const [name, value] = entries[0] ?? [];
  const kind = typeof value === "string" ? CREDENTIAL.exec(value)?.[1] : null;
  if (
    entries.length !== 1 ||
    !kind ||
    CREDENTIAL_ENV[kind as keyof typeof CREDENTIAL_ENV] !== name
  )
    throw unsafe;
  if (coworker !== owner)
    throw new Error(
      `${path} belongs to another Coworker. Each Coworker has its own agent home: choose another with --agent-home.`,
    );
  return { name, value: value as string };
}

/**
 * Saves a Console API key (`sk-ant-api…`) or a `claude setup-token` token
 * (`sk-ant-oat…`) for `owner` as the agent home's only credential: a new
 * 0600 file renamed into place in a private home, never written through a
 * link. False for any other value: nothing is written.
 */
export function saveClaudeCredential(
  home: string,
  credential: string,
  owner: string,
): boolean {
  const kind = CREDENTIAL.exec(credential)?.[1] as
    | keyof typeof CREDENTIAL_ENV
    | undefined;
  if (!kind) return false;
  if (!privateEntry(home, true) || !privateEntry(dirname(home), true))
    throw new Error(
      `${home} and its parent must be your own directories that only you can write, not links.`,
    );
  writePrivateFile(
    join(home, CLAUDE_CREDENTIAL_FILE),
    `${JSON.stringify({ coworker: owner, [CREDENTIAL_ENV[kind]]: credential })}\n`,
  );
  return true;
}
