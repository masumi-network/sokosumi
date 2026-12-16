import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

const CHOICE_KEYS = [
  "roomId",
  "organizationId",
  "agentDir",
  "agentHome",
  "cwd",
  "inferenceHost",
] as const satisfies readonly (keyof ChatRuntimeChoices)[];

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

export function readChatRuntimeChoices(
  target: ChatRuntimeTarget,
  homeDir?: string,
): ChatRuntimeChoices {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      readFileSync(chatRuntimeChoicesPath(target, homeDir), "utf8"),
    );
  } catch {
    return {};
  }
  const choices: ChatRuntimeChoices = {};
  if (!parsed || typeof parsed !== "object") return choices;
  for (const key of CHOICE_KEYS) {
    const value = (parsed as Record<string, unknown>)[key];
    if (typeof value === "string" && value) choices[key] = value;
  }
  return choices;
}

export function writeChatRuntimeChoices(
  target: ChatRuntimeTarget,
  choices: ChatRuntimeChoices,
  homeDir?: string,
): void {
  const path = chatRuntimeChoicesPath(target, homeDir);
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const value: Record<string, string> = {
    origin: target.origin,
    network: target.network,
    coworkerId: target.coworkerId,
  };
  for (const key of CHOICE_KEYS) {
    const item = choices[key];
    if (item) value[key] = item;
  }
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync keeps the mode of a file that already exists.
  chmodSync(path, 0o600);
}
