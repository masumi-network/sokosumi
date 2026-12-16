import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

import { createCoworkerHttpClient } from "../../api/http-client.js";
import { asRecord } from "../../api/models/parse-helpers.js";
import {
  type CliEnvironment,
  MAINNET_API_URL,
  PREPROD_API_URL,
  resolveRequestNetwork,
} from "../../auth/config.js";
import type { CredentialStore } from "../../auth/secure-store.js";
import {
  openAcpSession,
  splitAgentCommand,
} from "../../coworker/acp-client.js";
import { confineAgent } from "../../coworker/agent-sandbox.js";
import { serveChatRuntime } from "../../coworker/chat-runtime.js";
import { credentialOwner } from "../../coworker/claude-code.js";
import {
  agentAcpCommand,
  readChatRuntimeChoices,
} from "../../coworker/runtime-choices.js";
import {
  type ChatRuntimeCredential,
  type ChatRuntimeTarget,
  createChatRuntimeCredentialStore,
  readChatRuntimeCredential,
  saveChatRuntimeCredential,
} from "../../coworker/runtime-credentials.js";
import { redactErrorMessage } from "../../error-redaction.js";
import {
  asArray,
  type CommandOptions,
  type CommandOutput,
  optionString,
  writeJson,
} from "./command-helpers.js";

export interface ChatRuntimeDependencies {
  fetchImpl?: typeof fetch;
  env?: CliEnvironment;
  chatCredentialStore?: (
    target: ChatRuntimeTarget,
  ) => CredentialStore<ChatRuntimeCredential>;
  openSession?: typeof openAcpSession;
  /** Tests that exercise the ACP protocol, not the sandbox, pass the command through. */
  confine?: typeof confineAgent;
  pollMs?: number;
  /** Where `coworkers setup` saved its choices (`~/.sokosumi/chat-runtime`); tests pass a temp folder. */
  homeDir?: string;
}

const KEY_IMPORT_OPTIONS = new Set([
  "chat",
  "json",
  "api-key-stdin",
  "coworker-id",
  "api-url",
]);
const SERVE_OPTIONS = new Set([
  "api-key-stdin",
  "coworker-id",
  "api-url",
  "acp",
  "cwd",
  "agent-env",
  "agent-home",
  "allow-inference-host",
  "once",
]);

function isLoopback(hostname: string): boolean {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/**
 * Where a chat runtime talks to Core: the canonical origin, or an `--api-url`
 * the owner names on purpose (a local stack or a preview), and the Network
 * `SOKOSUMI_NETWORK` names (Mainnet without it). The frozen Preprod host is
 * refused: chat runtimes never use it.
 */
export function chatRuntimeTarget(
  options: CommandOptions,
  env: CliEnvironment,
  coworkerId: string,
): ChatRuntimeTarget & { named?: "mainnet" | "preprod" } {
  let url: URL;
  try {
    url = new URL(optionString(options, "api-url") ?? MAINNET_API_URL);
  } catch {
    throw new Error("--api-url must be a URL");
  }
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && isLoopback(url.hostname))
  ) {
    throw new Error("--api-url must use https, or http on this computer");
  }
  if (url.origin === new URL(PREPROD_API_URL).origin) {
    throw new Error(
      "The old Preprod host is frozen. Chat runtimes use https://api.sokosumi.com with SOKOSUMI_NETWORK=preprod.",
    );
  }
  const named = resolveRequestNetwork(env.SOKOSUMI_NETWORK, url.origin);
  return { origin: url.origin, network: named ?? "mainnet", named, coworkerId };
}

function agentEnvironment(
  names: string[],
  env: CliEnvironment,
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const name of names) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) {
      throw new Error(`--agent-env ${name} is not a variable name`);
    }
    // The runtime's own credentials never reach the agent.
    if (/^SOKOSUMI/iu.test(name)) {
      throw new Error("--agent-env cannot pass a SOKOSUMI_* variable");
    }
    const value = env[name];
    if (value !== undefined) childEnv[name] = value;
  }
  return childEnv;
}

function workingDirectory<T extends string | undefined>(
  value: T,
  name = "--cwd",
): T {
  if (value === undefined) return value;
  if (!value) throw new Error(`runtime serve requires ${name} DIR`);
  const directory = isAbsolute(value) ? value : resolve(value);
  if (!statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`${name} must be an existing directory`);
  }
  return directory as T;
}

/**
 * `runtime key-import --chat` and `runtime serve`: the chat runtime commands.
 * The key comes from stdin or the vault entry for this origin, Network and
 * Coworker, and never reaches the agent's arguments, environment or prompt.
 */
export async function runChatRuntimeCommand({
  command,
  options,
  stdout,
  coworkerId,
  readKey,
  dependencies,
  signal,
}: {
  command: "key-import" | "serve";
  options: CommandOptions;
  stdout: CommandOutput;
  coworkerId: string;
  /** The key piped to stdin, when `--api-key-stdin` is set. */
  readKey: () => Promise<string>;
  dependencies: ChatRuntimeDependencies;
  signal: AbortSignal;
}): Promise<void> {
  const allowed = command === "serve" ? SERVE_OPTIONS : KEY_IMPORT_OPTIONS;
  for (const name of Object.keys(options)) {
    if (!allowed.has(name)) {
      throw new Error(
        name === "preprod"
          ? "Chat runtimes name Preprod with SOKOSUMI_NETWORK=preprod, not --preprod"
          : `runtime ${command}${command === "key-import" ? " --chat" : ""} does not accept --${name}`,
      );
    }
  }
  const env = dependencies.env ?? process.env;
  const target = chatRuntimeTarget(options, env, coworkerId);
  const store = (
    dependencies.chatCredentialStore ?? createChatRuntimeCredentialStore
  )({
    origin: target.origin,
    network: target.network,
    coworkerId,
  });
  // What `coworkers setup` chose fills each serve flag left out.
  const saved =
    command === "serve"
      ? readChatRuntimeChoices(target, dependencies.homeDir)
      : {};
  const agentHome = optionString(options, "agent-home") ?? saved.agentHome;
  const inferenceHosts = asArray(options["allow-inference-host"]);
  const fromStdin = options["api-key-stdin"] === true;
  if (command === "key-import" && !fromStdin) {
    throw new Error("runtime key-import --chat requires --api-key-stdin");
  }
  const agentEnv =
    command === "serve"
      ? agentEnvironment(asArray(options["agent-env"]), env)
      : {};
  // The sandbox is set up before the key is read: a host that cannot confine the agent stops here.
  const serve =
    command === "serve"
      ? await (dependencies.confine ?? confineAgent)({
          command: splitAgentCommand(
            optionString(options, "acp") ??
              (saved.agentDir
                ? // Quoted: a home folder may hold spaces.
                  JSON.stringify(
                    agentAcpCommand(saved.agent ?? "codex", saved.agentDir),
                  )
                : ""),
          ),
          // Claude Code gets an empty folder per turn; confineAgent refuses a --cwd for it.
          cwd: workingDirectory(
            optionString(options, "cwd") ??
              (saved.agent === "claude-code" ? undefined : saved.cwd),
          ),
          home:
            agentHome === undefined
              ? undefined
              : workingDirectory(agentHome, "--agent-home"),
          env: agentEnv,
          inferenceHosts:
            inferenceHosts.length || !saved.inferenceHost
              ? inferenceHosts
              : [saved.inferenceHost],
          path: env.PATH,
          owner: credentialOwner(target),
        })
      : undefined;
  let apiKey = "";
  try {
    const stored = fromStdin ? undefined : readChatRuntimeCredential(store);
    apiKey = stored?.apiKey ?? (await readKey());
    const client = createCoworkerHttpClient({
      apiKey,
      fetchImpl: dependencies.fetchImpl,
      apiUrl: target.origin,
      // Core reads no header as Mainnet, so the header is sent only when named.
      network: target.named,
    });
    const scope = asRecord(
      asRecord(await client.get("/v1/coworkers/me/chat-runtime", signal)).data,
    );
    const roomId = asRecord(scope.room).id;
    if (
      asRecord(scope.coworker).id !== coworkerId ||
      typeof roomId !== "string" ||
      (stored && stored.roomId !== roomId)
    ) {
      throw new Error("The chat runtime key does not belong to this Coworker");
    }
    if (command === "key-import") {
      saveChatRuntimeCredential({ apiKey, roomId }, store);
      const result = {
        coworkerId,
        roomId,
        network: target.network,
        origin: target.origin,
        stored: true,
      };
      if (options.json) writeJson(stdout, result);
      else
        stdout.write(
          `Stored the chat runtime key for Coworker ${coworkerId} in Room ${roomId} (${target.network}, ${target.origin}) in the OS vault.\n`,
        );
      return;
    }
    if (!serve) return;
    const open = dependencies.openSession ?? openAcpSession;
    await serveChatRuntime({
      client,
      stdout,
      signal,
      once: options.once === true,
      pollMs: dependencies.pollMs,
      // Short values (`NO_BROWSER=1`) are flags, not secrets: redacting them would mangle answers.
      secrets: [
        apiKey,
        ...Object.values(agentEnv).filter(
          (value): value is string => value !== undefined && value.length >= 8,
        ),
      ],
      prepareTurn: (turnSignal) => {
        const { command, cwd, env, secrets, sessionMeta, close } =
          serve.prepareTurn();
        return {
          openSession: () =>
            open({ command, cwd, env, signal: turnSignal, sessionMeta }),
          secrets,
          close,
        };
      },
    });
  } catch (error) {
    throw new Error(redactErrorMessage(error, apiKey ? [apiKey] : []));
  } finally {
    await serve?.close();
  }
}
