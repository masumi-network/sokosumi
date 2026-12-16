import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  CHAT_AGENT_PACKAGES,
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

/**
 * Whether an install runs Claude Code: the Claude Agent SDK or the Claude
 * Code package sits in its `node_modules`, whatever adapter wraps it.
 */
export function isClaudeInstall(modules: string): boolean {
  return ["@anthropic-ai/claude-agent-sdk", "@anthropic-ai/claude-code"].some(
    (name) => existsSync(join(modules, name)),
  );
}

/** The adapter file `runtime serve` may run for Claude Code. */
export function claudeAdapterEntry(modules: string): string {
  return join(
    modules,
    CHAT_AGENT_PACKAGES["claude-code"].name,
    "dist",
    "index.js",
  );
}

/**
 * The model credential in a Claude Code agent home, or undefined when there
 * is none. A file that is a link, another user's, readable by others, or
 * not one credential of a known shape is refused.
 */
export function readClaudeCredential(
  home: string,
): { name: string; value: string } | undefined {
  const path = join(home, CLAUDE_CREDENTIAL_FILE);
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
  const unsafe = new Error(
    `${path} is not safe to use: it must be your own file that only you can read, holding one Anthropic key. Delete it and run \`sokosumi coworkers setup --agent claude-code\` again.`,
  );
  if (!privateEntry(home, true) || !privateEntry(path, false)) throw unsafe;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw unsafe;
  }
  const entries =
    parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? Object.entries(parsed)
      : [];
  const [name, value] = entries[0] ?? [];
  const kind = typeof value === "string" ? CREDENTIAL.exec(value)?.[1] : null;
  if (
    entries.length !== 1 ||
    !kind ||
    CREDENTIAL_ENV[kind as keyof typeof CREDENTIAL_ENV] !== name
  )
    throw unsafe;
  return { name, value: value as string };
}

/**
 * Saves a Console API key (`sk-ant-api…`) or a `claude setup-token` token
 * (`sk-ant-oat…`) as the agent home's only credential: a new 0600 file
 * renamed into place in a private home, never written through a link.
 * False for any other value: nothing is written.
 */
export function saveClaudeCredential(
  home: string,
  credential: string,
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
    `${JSON.stringify({ [CREDENTIAL_ENV[kind]]: credential })}\n`,
  );
  return true;
}
