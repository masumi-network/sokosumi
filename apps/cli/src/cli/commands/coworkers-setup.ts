import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";

import {
  type CoreHttpClient,
  createCoworkerHttpClient,
} from "../../api/http-client.js";
import type { Coworker } from "../../api/models/coworker.js";
import type { OrganizationWorkspace } from "../../api/models/organization-workspace.js";
import { asRecord } from "../../api/models/parse-helpers.js";
import type { Vendor } from "../../api/models/vendor.js";
import {
  createCoworker,
  createCoworkerApiKey,
  fetchCoworker,
  fetchCoworkers,
  grantCoworkerWorkspaceAccess,
} from "../../api/services/coworker-service.js";
import { fetchOrganizationWorkspaces } from "../../api/services/organization-workspace-service.js";
import { fetchUserIdentity } from "../../api/services/user-identity-service.js";
import {
  createVendor,
  fetchVendorMemberships,
} from "../../api/services/vendor-service.js";
import type { CliTargetConfig, RequestNetwork } from "../../auth/config.js";
import type { CredentialStore } from "../../auth/secure-store.js";
import {
  checkAgentFolders,
  checkInstallPrefix,
} from "../../coworker/agent-sandbox.js";
import {
  assertPinnedClaude,
  CLAUDE_CREDENTIAL_FILE,
  credentialOwner,
  readClaudeCredential,
  saveClaudeCredential,
} from "../../coworker/claude-code.js";
import {
  agentAcpCommand,
  agentPackageSpec,
  CHAT_AGENT_PACKAGES,
  CHAT_AGENTS,
  CHOICE_INFERENCE_HOSTS,
  type ChatAgent,
  type ChatRuntimeChoices,
  coworkerUsingHome,
  installedVersion,
  launcherEntry,
  readChatRuntimeChoices,
  writeChatRuntimeChoices,
} from "../../coworker/runtime-choices.js";
import {
  type ChatRuntimeCredential,
  type ChatRuntimeTarget,
  createChatRuntimeCredentialStore,
  readChatRuntimeCredential,
  saveChatRuntimeCredential,
} from "../../coworker/runtime-credentials.js";
import { redactErrorMessage } from "../../error-redaction.js";
import { CliError } from "../errors.js";
import { chatRuntimeTarget } from "./chat-runtime.js";
import {
  asArray,
  type CommandOptions,
  type CommandOutput,
  option,
  optionBoolean,
  optionString,
  parsePositiveInteger,
  shellSingleQuote,
  writeJson,
} from "./command-helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_KEY_DAYS = 30;
const MAX_KEY_DAYS = 365;
/** A stored key with less left than this is flagged for `--renew-key`. */
const RENEW_BEFORE_DAYS = 7;
const INFERENCE_HOSTS = [
  { host: "api.openai.com", label: "OpenAI API key" },
  { host: "chatgpt.com", label: "ChatGPT login" },
] as const;
const STEPS = [
  "Vendor",
  "Coworker",
  "Workspace access",
  "Channel",
  "Runtime key",
  "Local agent",
  "Check",
] as const;
type StepName = (typeof STEPS)[number];

/** Prompts, files and programs `coworkers setup` uses; tests pass fakes. */
export interface CoworkerSetupContext {
  /** A person at a terminal who can answer questions. */
  interactive: boolean;
  /** Asks one question on stderr and returns the answer. */
  ask: (question: string) => Promise<string>;
  /** Like `ask`, without echoing what is typed: for a model credential. */
  askSecret: (question: string) => Promise<string>;
  /** All of stdin, for `--model-key-stdin`. */
  readStdin: () => Promise<string>;
  homeDir: string;
  /** Runs a local program on the terminal, its output on stderr; returns the exit code. */
  run: (command: string, args: string[], env?: NodeJS.ProcessEnv) => number;
  chatCredentialStore: (
    target: ChatRuntimeTarget,
  ) => CredentialStore<ChatRuntimeCredential>;
  fetchImpl?: typeof fetch;
  now: () => number;
  platform: NodeJS.Platform;
}

/**
 * Reads one line from a terminal in raw mode and echoes nothing: readline
 * writes each typed character back itself, whatever `stty -echo` says.
 * Backspace deletes, Ctrl-C and Ctrl-D cancel.
 */
export function readHiddenLine(
  input: NodeJS.ReadStream,
  output: NodeJS.WritableStream,
  question: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let value = "";
    const raw = input.isRaw;
    const finish = (error?: Error) => {
      input.off("data", onData);
      input.setRawMode(raw);
      input.pause();
      output.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    // An escape sequence (bracketed paste, arrow keys) is dropped whole.
    let escape: "" | "start" | "csi" = "";
    const onData = (chunk: Buffer | string) => {
      for (const char of String(chunk)) {
        if (escape === "start") {
          escape = char === "[" ? "csi" : "";
          continue;
        }
        if (escape === "csi") {
          if (char >= "@" && char <= "~") escape = "";
          continue;
        }
        if (char === "\u001b") {
          escape = "start";
          continue;
        }
        if (char === "\r" || char === "\n") return finish();
        if (char === "\u0003" || char === "\u0004")
          return finish(new Error("Cancelled. Nothing was saved."));
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    output.write(question);
    input.setRawMode(true);
    input.setEncoding("utf8");
    input.on("data", onData);
    input.resume();
  });
}

export function defaultCoworkerSetupContext(): CoworkerSetupContext {
  const ask = async (question: string) => {
    const prompt = createInterface({
      input: process.stdin,
      output: process.stderr,
    });
    try {
      return await prompt.question(question);
    } finally {
      prompt.close();
    }
  };
  return {
    interactive: process.stdin.isTTY === true && process.stderr.isTTY === true,
    ask,
    askSecret: (question) =>
      readHiddenLine(process.stdin, process.stderr, question),
    readStdin: async () => readFileSync(0, "utf8"),
    homeDir: homedir(),
    run: (command, args, env) =>
      spawnSync(command, args, {
        // stdout goes to stderr: `--json` keeps stdout for its one result.
        stdio: ["inherit", 2, "inherit"],
        env: env ? { ...process.env, ...env } : process.env,
      }).status ?? 1,
    chatCredentialStore: createChatRuntimeCredentialStore,
    now: Date.now,
    platform: process.platform,
  };
}

interface StepResult {
  step: StepName;
  status: "done" | "changed" | "todo" | "stopped" | "waiting";
  detail: string;
}

/** Ends the run at one step: a step `--check` would change, or one someone else must do. */
class Halt extends Error {
  constructor(
    readonly status: "todo" | "stopped",
    message: string,
    readonly code:
      | "VALIDATION"
      | "PERMISSION_DENIED"
      | "UNKNOWN" = "VALIDATION",
  ) {
    super(message);
  }
}

function slugify(value: string): string {
  return value
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 60)
    .replace(/-+$/u, "");
}

function absolute(path: string, homeDir: string): string {
  const expanded = path.startsWith("~/") ? join(homeDir, path.slice(2)) : path;
  // One spelling per folder: no trailing slash, `.` or `..`.
  return resolve(expanded);
}

export interface CoworkersSetupInput {
  client: CoreHttpClient;
  /** The client that acts in one Organization Workspace (`X-Organization-Slug`). */
  clientFor: (organizationSlug: string) => CoreHttpClient;
  stdout: CommandOutput;
  json: boolean;
  target?: CliTargetConfig["target"];
  apiUrl: string;
  network?: RequestNetwork;
  options?: CommandOptions;
  context: CoworkerSetupContext;
  signal?: AbortSignal;
}

export function parseSetupAgent(
  options: CommandOptions | undefined,
): ChatAgent | undefined {
  const agentFlag = asArray(option(options, "agent"));
  if (
    agentFlag.length > 1 ||
    (agentFlag[0] !== undefined &&
      !CHAT_AGENTS.includes(agentFlag[0] as ChatAgent))
  )
    throw new CliError(
      "VALIDATION",
      `--agent takes one of: ${CHAT_AGENTS.join(", ")}. Nothing changed.`,
    );
  return agentFlag[0] as ChatAgent | undefined;
}

/**
 * `sokosumi coworkers setup`: from no Vendor to a chat Coworker its owner's
 * `runtime serve` answers. Core holds the state, so each run re-reads it,
 * skips what is done and continues at the first step that is not. Local
 * choices go to `~/.sokosumi/chat-runtime`, the key straight into the OS
 * vault. The key is never printed, logged or written anywhere else.
 */
export async function runCoworkersSetup({
  client,
  clientFor,
  stdout,
  json,
  target,
  apiUrl,
  network,
  options,
  context,
  signal,
}: CoworkersSetupInput): Promise<void> {
  const requestedAgent = parseSetupAgent(options);
  if (target === "preprod")
    throw new Error(
      "The old Preprod host is frozen. Chat Coworkers use https://api.sokosumi.com with SOKOSUMI_NETWORK=preprod.",
    );
  // Setup acts in the Workspace --workspace-id names; these scope flags would be ignored.
  for (const flag of ["organization-id", "organization-slug", "personal"])
    if (option(options, flag) !== undefined)
      throw new Error(
        `coworkers setup does not take --${flag}. Name the Organization Workspace with --workspace-id ORGANIZATION_ID.`,
      );
  // The runtime and its vault entry use the origin, so a base path would send
  // the key elsewhere. The URL itself is never echoed: it may carry a password.
  const parsedUrl = new URL(apiUrl);
  if (parsedUrl.username || parsedUrl.password)
    throw new Error(
      "coworkers setup needs a Core URL without a user name or password in it.",
    );
  if (parsedUrl.pathname.replace(/\/+$/u, "") !== "")
    throw new Error(
      "coworkers setup needs a Core URL without a path, such as https://api.sokosumi.com.",
    );
  const check = optionBoolean(options, "check");
  const yes = optionBoolean(options, "yes");
  const interactive = context.interactive && !json && !check;
  const keyDays =
    parsePositiveInteger(option(options, "key-days"), "--key-days") ??
    DEFAULT_KEY_DAYS;
  if (keyDays > MAX_KEY_DAYS)
    throw new Error(
      `A chat runtime key lives at most ${MAX_KEY_DAYS} days (--key-days ${MAX_KEY_DAYS})`,
    );
  const base = chatRuntimeTarget(
    { "api-url": apiUrl },
    { SOKOSUMI_NETWORK: network },
    "-",
  );
  const envPrefix = base.named === "preprod" ? "SOKOSUMI_NETWORK=preprod " : "";
  const apiFlag = target === "custom" ? ` --api-url ${base.origin}` : "";
  const cli = `${envPrefix}sokosumi${apiFlag}`;
  const results: StepResult[] = [];
  const say = (line: string) => {
    if (!json) stdout.write(`${line}\n`);
  };
  const record = (
    step: StepName,
    status: StepResult["status"],
    detail: string,
  ) => {
    results.push({ step, status, detail });
    const mark =
      status === "done" || status === "changed"
        ? " ✓"
        : status === "todo"
          ? " (to do)"
          : "";
    say(
      `[${STEPS.indexOf(step) + 1}/${STEPS.length}] ${`${step} `.padEnd(18, ".")} ${detail}${mark}`,
    );
  };
  const todo = (detail: string) => {
    if (check) throw new Halt("todo", detail);
  };
  /** An answer: the flag, then a saved choice, then the person, then `--yes`'s default. */
  const choose = async (
    question: string,
    flag: string,
    value: string | undefined,
    fallback: string | undefined,
  ): Promise<string> => {
    if (value) return value;
    if (interactive) {
      const answer = (
        await context.ask(`  ${question}${fallback ? ` [${fallback}]` : ""}: `)
      ).trim();
      if (answer || fallback) return answer || (fallback as string);
    } else if (yes && fallback) return fallback;
    throw new Halt(
      check ? "todo" : "stopped",
      `${question}: add --${flag}${fallback ? ` (or --yes for ${fallback})` : ""}.`,
    );
  };
  const pick = async <T>(
    question: string,
    flag: string,
    items: readonly T[],
    label: (item: T) => string,
  ): Promise<T> => {
    if (!interactive)
      throw new Halt(
        check ? "todo" : "stopped",
        `${question} Add --${flag} with one of: ${items.map(label).join(", ")}.`,
      );
    const lines = items.map(
      (item, index) => `    ${index + 1}) ${label(item)}`,
    );
    const answer = Number.parseInt(
      await context.ask(`  ${question}\n${lines.join("\n")}\n  > `),
      10,
    );
    if (!(answer >= 1 && answer <= items.length))
      throw new Error("No choice made. Nothing else changed.");
    return items[answer - 1] as T;
  };

  const user = await fetchUserIdentity(client, signal);
  say(
    `Signed in as ${user.email} (User ID ${user.id}) on ${base.origin}, Network ${base.network}.`,
  );
  const { organizationWorkspaces } = await fetchOrganizationWorkspaces(
    client,
    signal,
  );
  if (!organizationWorkspaces.length)
    throw new CliError(
      "VALIDATION",
      "You are in no Organization Workspace. Create or join one in the Sokosumi web app (Workspace switcher), then run `sokosumi coworkers setup` again. Nothing changed.",
    );

  const renewKey = optionBoolean(options, "renew-key");

  let step: StepName = "Vendor";
  let coworker: Coworker | undefined;
  let id = "";
  let name = "";
  let vendor: Pick<Vendor, "id" | "name"> | undefined;
  let organization: OrganizationWorkspace | undefined;
  let roomId: string | undefined;
  let roomName = "";
  let runtime: ChatRuntimeTarget & { named?: RequestNetwork } = base;
  let choices: ChatRuntimeChoices = {};
  let stored: ChatRuntimeCredential | undefined;
  let enabled: boolean | null = null;
  let switchedAgent = false;
  /** A model credential setup was handed: redacted from any error. */
  let modelSecret = "";
  const save = (update: ChatRuntimeChoices) => {
    choices = { ...choices, ...update };
    if (!check) writeChatRuntimeChoices(runtime, choices, context.homeDir);
  };
  const local = (local: string) =>
    local.startsWith(`${context.homeDir}/`)
      ? `~${local.slice(context.homeDir.length)}`
      : local;

  try {
    // 1. Vendor, found through the Coworker when there is one.
    const coworkerId = optionString(options, "coworker-id")?.trim();
    const { vendors } = await fetchVendorMemberships(client, signal);
    const administered = vendors.filter((item) => item.role === "admin");
    let mine: Coworker[] = [];
    if (coworkerId) {
      ({ coworker } = await fetchCoworker(client, coworkerId, signal, {
        scope: "owned",
      }));
    } else {
      const { coworkers } = await fetchCoworkers(
        client,
        { scope: "owned", capabilities: "chat" },
        signal,
      );
      mine = coworkers.filter(
        (item) => item.chatRuntimeOwnerUserId === user.id,
      );
      const vendorId = optionString(options, "vendor-id")?.trim();
      if (vendorId) mine = mine.filter((item) => item.vendor?.id === vendorId);
      if (mine.length === 1) coworker = mine[0];
      else if (mine.length > 1)
        coworker = await pick(
          "Which of your chat Coworkers?",
          "coworker-id",
          mine,
          (item) => `${item.name} [${item.id}]`,
        );
    }
    if (coworker) {
      vendor = coworker.vendor ?? undefined;
      if (!vendor)
        throw new Error(`Core returned no Vendor for Coworker ${coworker.id}.`);
      record(step, "done", `${vendor.name ?? vendor.id} [${vendor.id}]`);
    } else {
      const vendorId = optionString(options, "vendor-id")?.trim();
      if (vendorId) {
        vendor = administered.find((item) => item.id === vendorId);
        if (!vendor)
          throw new Halt(
            "stopped",
            `You are no admin of Vendor ${vendorId}. Leave out --vendor-id to use or create your own.`,
          );
      } else if (administered.length === 1) vendor = administered[0];
      else if (administered.length > 1)
        vendor = await pick(
          "Which Vendor publishes the Coworker?",
          "vendor-id",
          administered,
          (item) => `${item.name ?? item.id} [${item.id}]`,
        );
      if (vendor)
        record(step, "done", `${vendor.name ?? vendor.id} [${vendor.id}]`);
      else {
        todo("You administer no Vendor. Setup creates one.");
        const vendorName = await choose(
          "Vendor name",
          "vendor-name",
          optionString(options, "vendor-name")?.trim(),
          `${user.email.split("@")[0]} agents`,
        );
        const created = await createVendor(
          client,
          { name: vendorName, slug: slugify(vendorName) },
          signal,
        );
        vendor = created.vendor;
        record(
          step,
          "changed",
          `Created ${vendor.name ?? vendorName} [${vendor.id}]`,
        );
      }
    }

    // 2. Coworker: yours to run. Its runtime owner is set only when it is created.
    step = "Coworker";
    if (coworker) {
      if (coworker.chatRuntimeOwnerUserId !== user.id)
        throw new Halt(
          "stopped",
          `${coworker.name} [${coworker.id}] is ${coworker.chatRuntimeOwnerUserId ? "answered by another person's runtime" : "not answered by a local runtime"}. The runtime owner is set only when a Coworker is created: leave out --coworker-id to create your own.`,
        );
      if (!coworker.capabilities.includes("chat"))
        throw new Halt(
          "stopped",
          `${coworker.name} [${coworker.id}] has no chat capability.`,
        );
      record(
        step,
        "done",
        `${coworker.name} [${coworker.id}], runtime owner: you`,
      );
    } else {
      todo("Setup creates a chat Coworker your runtime answers.");
      const coworkerName = await choose(
        "Coworker name",
        "name",
        optionString(options, "name")?.trim(),
        `${user.email.split("@")[0]} Codex`,
      );
      ({ coworker } = await createCoworker(
        client,
        {
          vendorId: vendor.id,
          name: coworkerName,
          capabilities: ["chat"],
          chatRuntimeOwnerUserId: user.id,
        },
        signal,
      ));
      record(
        step,
        "changed",
        `Created ${coworker.name} [${coworker.id}], runtime owner: you`,
      );
    }
    if (!coworker.id) throw new Error("Core returned no Coworker ID.");
    id = coworker.id;
    name = coworker.name ?? id;
    runtime = chatRuntimeTarget(
      { "api-url": apiUrl },
      { SOKOSUMI_NETWORK: network },
      id,
    );
    choices = readChatRuntimeChoices(runtime, context.homeDir);
    const savedAgent = choices.agentDir
      ? (choices.agent ?? "codex")
      : undefined;
    const switching =
      requestedAgent !== undefined &&
      savedAgent !== undefined &&
      requestedAgent !== savedAgent;
    const preserveKey = switching && !renewKey;
    const requireRenewal = () =>
      new Halt(
        check ? "todo" : "stopped",
        "Switching the agent requires the saved Workspace, channel and a usable key for that channel. Run again with --renew-key to issue a new key, then restart runtime serve.",
      );

    // 3. Workspace access in one Organization Workspace.
    step = "Workspace access";
    const rows = asRecord(
      await client.get<unknown>(
        `/v1/coworkers/${encodeURIComponent(id)}/workspace-access`,
        signal,
      ),
    ).data;
    const access = (Array.isArray(rows) ? rows : [])
      .map(asRecord)
      .filter((row) => row.workspaceKind === "organization");
    const statusIn = (org: OrganizationWorkspace) =>
      access.find((row) => org.slug && row.workspaceDisplayDetail === org.slug)
        ?.status as string | undefined;
    const workspaceId =
      optionString(options, "workspace-id")?.trim() ?? choices.organizationId;
    if (
      preserveKey &&
      choices.organizationId &&
      workspaceId !== choices.organizationId
    )
      throw requireRenewal();
    organization =
      organizationWorkspaces.find(
        (org) => org.organizationId === workspaceId,
      ) ??
      organizationWorkspaces.find((org) => statusIn(org) === "GRANTED") ??
      organizationWorkspaces.find((org) => statusIn(org) === "PENDING");
    if (workspaceId && organization?.organizationId !== workspaceId)
      throw new Halt(
        "stopped",
        `You are not in Organization Workspace ${workspaceId}. Run \`sokosumi workspaces list\`.`,
      );
    if (!organization)
      organization =
        organizationWorkspaces.length === 1
          ? organizationWorkspaces[0]
          : await pick(
              "Which Organization Workspace may use the Coworker?",
              "workspace-id",
              organizationWorkspaces,
              (org) => `${org.name ?? org.slug} [${org.organizationId}]`,
            );
    const orgName =
      organization.name ?? organization.slug ?? organization.organizationId;
    let status = statusIn(organization);
    if (status !== "GRANTED" && status !== "PENDING" && status !== undefined)
      throw new Halt(
        "stopped",
        `Access in ${orgName} is ${status}. An owner or admin of ${orgName} must restore it.`,
        "PERMISSION_DENIED",
      );

    // 4 (read first): the channel is chosen before access is requested, so a
    // missing answer stops before anything in Core changes.
    step = "Channel";
    if (!organization.slug)
      throw new Error(`Core returned no slug for ${orgName}.`);
    const orgClient = clientFor(organization.slug);
    const orgId = organization.organizationId;
    const usable = (room: Record<string, unknown>) =>
      room.kind !== "direct" &&
      room.organizationId === orgId &&
      (room.discoverability === "public" ||
        room.discoverability === "private") &&
      room.myAccess === "member" &&
      room.isReadOnly !== true;
    const joined = (room: Record<string, unknown>) =>
      Array.isArray(room.coworkerMembers) &&
      room.coworkerMembers.some((member) => asRecord(member).id === id);
    /** One Room by ID in this Workspace, or undefined when Core has none for you. */
    const readRoom = async (roomId: string) => {
      try {
        const room = asRecord(
          asRecord(
            await orgClient.get<unknown>(
              `/v1/chats/rooms/${encodeURIComponent(roomId)}`,
              signal,
            ),
          ).data,
        );
        return usable(room) ? room : undefined;
      } catch (error) {
        if (asRecord(error).status === 404 || asRecord(error).status === 403)
          return undefined;
        throw error;
      }
    };
    const wanted = optionString(options, "chat-room-id")?.trim();
    if (
      preserveKey &&
      (!choices.roomId || (wanted && wanted !== choices.roomId))
    )
      throw requireRenewal();
    let room = wanted
      ? await readRoom(wanted)
      : choices.roomId
        ? await readRoom(choices.roomId)
        : undefined;
    if (preserveKey && (!room || room.id !== choices.roomId))
      throw requireRenewal();

    const readKey = () => {
      const store = context.chatCredentialStore(runtime);
      // runtime serve runs only on macOS, where the Keychain is this vault.
      if (store.isSupported === false)
        throw new Halt(
          check ? "todo" : "stopped",
          "This computer has no OS vault for the key. runtime serve runs on macOS: run setup there, in your desktop session.",
          "UNKNOWN",
        );
      let raw: unknown;
      try {
        raw = store.read();
      } catch {
        // Not "missing": a new key would revoke the one a running runtime uses.
        throw new Halt(
          "stopped",
          "The OS vault could not be read. Unlock it (or sign in to the desktop session) and run setup again. Setup does not replace a key it cannot see.",
          "UNKNOWN",
        );
      }
      stored = raw ? readChatRuntimeCredential(store) : undefined;
      return { store, raw };
    };
    const expiry = () => Date.parse(stored?.expiresAt ?? "");
    if (preserveKey) step = "Runtime key";
    const savedKey = preserveKey ? readKey() : undefined;
    if (preserveKey) {
      if (
        !stored ||
        stored.roomId !== choices.roomId ||
        expiry() <= context.now()
      )
        throw requireRenewal();
    }
    if (wanted && !room)
      throw new Halt(
        "stopped",
        `Room ${wanted} is no internal channel of ${orgName} you are in.`,
      );
    const channels: Record<string, unknown>[] = [];
    if (!room) {
      // Every page: the list is newest first, so the Coworker's channel may be far down.
      let cursor: string | undefined;
      for (let page = 0; page < 50; page += 1) {
        const listed = asRecord(
          await orgClient.get<unknown>(
            `/v1/chats/rooms?kind=channel&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
            signal,
          ),
        );
        const rows = (Array.isArray(listed.data) ? listed.data : []).map(
          asRecord,
        );
        channels.push(...rows.filter(usable));
        room = channels.find(joined);
        const next = asRecord(asRecord(listed.meta).pagination).nextCursor;
        if (room || typeof next !== "string" || !next) break;
        cursor = next;
      }
    }
    const newSlug = slugify(coworker.slug ?? name) || "coworker";
    const createNew = `Create a new private channel #${newSlug}`;
    if (!room && !yes) {
      if (!interactive)
        throw new Halt(
          check ? "todo" : "stopped",
          `Choose the channel: add --chat-room-id ROOM_ID, or --yes to create #${newSlug}.`,
        );
      room = await pick(
        "Pick a channel you are in, or create one:",
        "chat-room-id",
        [...channels, undefined],
        (item) =>
          item
            ? `#${String(item.slug ?? item.name)} (${String(item.discoverability)})`
            : createNew,
      );
    }

    // 3. Workspace access, now that every answer up to the channel is known.
    step = "Workspace access";
    if (status === undefined) {
      todo(`Setup requests access in ${orgName}.`);
      ({ status } = (
        await grantCoworkerWorkspaceAccess(
          client,
          id,
          { organizationId: orgId },
          signal,
        )
      ).access);
    }
    if (status === "PENDING")
      throw new Halt(
        "stopped",
        `Access in ${orgName} is PENDING. Ask an owner or admin of ${orgName} to approve ${name} in the Sokosumi web app, then run setup again.`,
        "PERMISSION_DENIED",
      );
    if (status !== "GRANTED")
      throw new Halt(
        "stopped",
        `Access in ${orgName} is ${status}.`,
        "PERMISSION_DENIED",
      );
    record(step, "done", `GRANTED in ${orgName}`);
    if (!preserveKey) save({ organizationId: orgId });

    // 4. An internal channel you and the Coworker are both in.
    step = "Channel";
    if (!room) {
      todo(`Setup creates the private channel #${newSlug} with ${name}.`);
      const created = asRecord(
        asRecord(
          await orgClient.post<unknown>(
            "/v1/chats/rooms",
            {
              kind: "channel",
              name: name,
              slug: newSlug,
              discoverability: "private",
              coworkerIds: [id],
            },
            signal,
          ),
        ).data,
      );
      if (typeof created.id !== "string")
        throw new Error("Core returned no Room ID for the new channel.");
      roomId = created.id;
      roomName = `#${String(created.slug ?? newSlug)}`;
      record(step, "changed", `Created ${roomName} with ${name}`);
    } else {
      roomId = String(room.id);
      roomName = `#${String(room.slug ?? room.name)}`;
      if (joined(room)) record(step, "done", `${roomName}, ${name} is in it`);
      else {
        todo(`Setup adds ${name} to ${roomName}.`);
        await orgClient.post<unknown>(
          `/v1/chats/rooms/${encodeURIComponent(roomId)}/members`,
          { coworkerIds: [id] },
          signal,
        );
        record(step, "changed", `Added ${name} to ${roomName}`);
      }
    }
    if (!preserveKey) save({ roomId });

    // 5. The Room's runtime key, from Core straight into the OS vault.
    step = "Runtime key";
    {
      const { store, raw } = savedKey ?? readKey();
      const until = expiry();
      const left = until - context.now();
      const renew = renewKey;
      const keep =
        stored?.roomId === roomId &&
        !renew &&
        (Number.isNaN(until) || left > 0);
      if (preserveKey && !keep) throw requireRenewal();
      if (keep && stored)
        record(
          step,
          "done",
          Number.isNaN(until)
            ? "Stored in the OS vault (imported; expiry unknown)"
            : left > RENEW_BEFORE_DAYS * DAY_MS
              ? `Stored in the OS vault, valid until ${new Date(until).toISOString().slice(0, 10)}`
              : `Stored in the OS vault, but it expires ${new Date(until).toISOString().slice(0, 10)}. Renew with --renew-key, then restart runtime serve.`,
        );
      else {
        todo(
          stored?.roomId === roomId
            ? "Setup renews the stored key."
            : `Setup creates a key for ${roomName} and stores it in the OS vault.`,
        );
        // A new key revokes the old one in Core: prove the vault takes a write first.
        if (raw) {
          try {
            store.write(raw as ChatRuntimeCredential);
          } catch {
            throw new Halt(
              "stopped",
              "The OS vault refused a write. Unlock it and run setup again; the stored key was left in place.",
              "UNKNOWN",
            );
          }
        }
        const { apiKey } = await createCoworkerApiKey(
          client,
          id,
          {
            name: "coworkers setup",
            chatRoomId: roomId,
            expiresAt: new Date(context.now() + keyDays * DAY_MS).toISOString(),
          },
          signal,
        );
        const credential = {
          apiKey: String(asRecord(apiKey).token ?? ""),
          roomId,
          expiresAt:
            typeof apiKey.expiresAt === "string" ? apiKey.expiresAt : null,
        };
        try {
          saveChatRuntimeCredential(credential, store);
        } catch {
          throw new Halt(
            "stopped",
            "Core created a key, but the OS vault did not store it. Unlock the vault and run setup again; the next key replaces this one.",
            "UNKNOWN",
          );
        }
        stored = credential;
        record(
          step,
          "changed",
          `${stored.roomId === roomId && renew ? "Renewed" : "Created"} a key valid until ${credential.expiresAt?.slice(0, 10) ?? "unknown"} and stored it in the OS vault${renew ? ". Restart runtime serve: the old key is revoked" : ""}`,
        );
      }
    }

    // 6. The local agent: which one, install, its own home and model login, a working folder.
    step = "Local agent";
    let agent = requestedAgent ?? savedAgent;
    if (!agent && interactive) {
      const answer = await context.ask(
        "  Which agent answers?  1) Codex  2) Claude Code  [1]\n  > ",
      );
      agent = answer.trim() === "2" ? "claude-code" : "codex";
    }
    agent ??= "codex";
    // Another agent than last time: its own folders, and the old choices stay
    // on disk until the new agent is ready, so a stop leaves the old one working.
    // A switch changes the agent and what belongs to it, chosen as in a first
    // setup: its folder, home and host. The room, Organization and working
    // folder stay; the working folder is checked like any other.
    const prior: ChatRuntimeChoices = switching
      ? { cwd: choices.cwd }
      : choices;
    const claude = agent === "claude-code";
    const agentPackage = CHAT_AGENT_PACKAGES[agent];
    const spec = agentPackageSpec(agent);
    const agentDir = absolute(
      await choose(
        "Agent folder",
        "agent-dir",
        optionString(options, "agent-dir") ?? prior.agentDir,
        join(
          context.homeDir,
          ".sokosumi",
          "agents",
          claude ? "claude-agent-acp" : "codex-acp",
        ),
      ),
      context.homeDir,
    );
    const modules = join(agentDir, "node_modules");
    // The pinned version, and a launcher that runs that package's own entry:
    // runtime serve's rules, checked before Ready.
    const pinnedInstall = () => {
      if (installedVersion(modules, agentPackage.name) !== agentPackage.version)
        return false;
      try {
        const launcher = realpathSync.native(agentAcpCommand(agent, agentDir));
        const entry = launcherEntry(
          modules,
          agentPackage.name,
          agentPackage.bin,
        );
        if (!entry || launcher !== realpathSync.native(entry)) return false;
        if (claude)
          assertPinnedClaude(launcher, realpathSync.native(modules), []);
        return true;
      } catch {
        return false;
      }
    };
    let installNow = false;
    if (existsSync(agentAcpCommand(agent, agentDir))) {
      if (!pinnedInstall())
        throw new Halt(
          "stopped",
          `${local(agentDir)} does not hold ${spec}. Choose an empty folder with --agent-dir, or remove that one.`,
        );
    } else {
      todo(`Setup installs ${spec} into ${local(agentDir)}.`);
      const install =
        yes ||
        (interactive &&
          !/^n/iu.test(
            await context.ask(
              `  Install ${spec} into ${local(agentDir)}? [Y/n] `,
            ),
          ));
      if (!install)
        throw new Halt(
          "stopped",
          `Install it with \`npm install --ignore-scripts --prefix ${shellSingleQuote(agentDir)} ${spec}\`, or add --yes.`,
        );
      installNow = true;
    }
    const agentHome = absolute(
      await choose(
        `Agent home (its own model login, not your ${claude ? "~/.claude" : "~/.codex"})`,
        "agent-home",
        optionString(options, "agent-home") ?? prior.agentHome,
        join(
          context.homeDir,
          ".sokosumi",
          "agents",
          // One home per Coworker: each has its own dedicated credential.
          claude ? `claude-home-${id}` : "codex-home",
        ),
      ),
      context.homeDir,
    );
    if (claude) {
      if (option(options, "cwd") !== undefined)
        throw new Halt(
          "stopped",
          "Claude Code gets an empty working folder of its own: drop --cwd.",
        );
      const other = coworkerUsingHome(runtime, agentHome, context.homeDir);
      if (other)
        throw new Halt(
          "stopped",
          `${local(agentHome)} is Coworker ${other}'s agent home. Choose another with --agent-home: each Coworker has its own credential.`,
        );
    }
    const cwd = claude
      ? undefined
      : absolute(
          await choose(
            "Working folder the agent may read",
            "cwd",
            optionString(options, "cwd") ?? prior.cwd,
            join(context.homeDir, ".sokosumi", "agents", "workdir"),
          ),
          context.homeDir,
        );
    if (!check) {
      mkdirSync(agentHome, { recursive: true, mode: 0o700 });
      if (cwd) mkdirSync(cwd, { recursive: true });
    }
    const owner = credentialOwner(runtime);
    // The rules runtime serve enforces, before any install, the login and Ready.
    const folders = () => {
      if (
        check &&
        ![agentHome, cwd].every(
          (path) => path === undefined || existsSync(path),
        )
      )
        return;
      try {
        checkAgentFolders(cwd, modules, agentHome);
      } catch (error) {
        throw new Halt(
          "stopped",
          `${error instanceof Error ? error.message : String(error)}. Choose other folders with --agent-dir, --agent-home${claude ? "" : " and --cwd"}.`,
        );
      }
    };
    folders();
    // npm writes the whole install folder, not only its node_modules.
    if (installNow)
      try {
        checkInstallPrefix(
          agentDir,
          cwd ?? (switching ? prior.cwd : undefined),
          agentHome,
        );
      } catch (error) {
        throw new Halt(
          "stopped",
          `${error instanceof Error ? error.message : String(error)}. Choose other folders with --agent-dir, --agent-home${claude ? "" : " and --cwd"}.`,
        );
      }
    if (installNow) {
      mkdirSync(agentDir, { recursive: true });
      // No install script runs: npm would run it outside the sandbox.
      if (
        context.run("npm", [
          "install",
          "--ignore-scripts",
          "--prefix",
          agentDir,
          "--no-fund",
          "--no-audit",
          spec,
        ]) !== 0 ||
        !existsSync(agentAcpCommand(agent, agentDir)) ||
        !pinnedInstall()
      )
        throw new Error(`npm could not install ${spec} into ${agentDir}.`);
      folders();
    }
    if (!switching) save({ agent, agentDir });
    const hosts = CHOICE_INFERENCE_HOSTS[agent];
    let inferenceHost =
      asArray(option(options, "allow-inference-host"))[0] ??
      prior.inferenceHost ??
      (claude ? hosts[0] : undefined);
    if (inferenceHost && !hosts.includes(inferenceHost))
      throw new Halt(
        "stopped",
        claude
          ? `Claude Code reaches only ${hosts[0]}.`
          : `Setup knows Codex's two inference hosts: --allow-inference-host ${hosts.join(" or ")}. Pass any other to runtime serve yourself.`,
      );
    if (!inferenceHost) {
      if (interactive) {
        const answer = await context.ask(
          `  How does Codex sign in?  ${INFERENCE_HOSTS.map((item, index) => `${index + 1}) ${item.label}`).join("  ")}\n  > `,
        );
        inferenceHost =
          INFERENCE_HOSTS[Number.parseInt(answer, 10) - 1]?.host ??
          INFERENCE_HOSTS[0].host;
      } else if (yes) inferenceHost = INFERENCE_HOSTS[0].host;
      else
        throw new Halt(
          check ? "todo" : "stopped",
          `How Codex signs in: add --allow-inference-host api.openai.com (OpenAI API key) or chatgpt.com (ChatGPT login), or --yes for api.openai.com.`,
        );
    }
    let credentialNote = "";
    if (claude) {
      const file = join(agentHome, CLAUDE_CREDENTIAL_FILE);
      const fromStdin = optionBoolean(options, "model-key-stdin");
      let present = false;
      try {
        present =
          existsSync(agentHome) && !!readClaudeCredential(agentHome, owner);
      } catch (error) {
        throw new Halt(
          "stopped",
          error instanceof Error ? error.message : String(error),
        );
      }
      if (fromStdin || !present) {
        const how = `Create a model credential only for this Coworker, not your personal Claude login: an Anthropic Console API key (https://console.anthropic.com/settings/keys, ideally in its own Workspace with a spend limit) or a long-lived token from \`claude setup-token\`. Setup saves it in ${local(file)}, which the agent can read.`;
        todo(`Claude Code has no model credential yet. ${how}`);
        if (fromStdin) modelSecret = (await context.readStdin()).trim();
        else if (interactive)
          modelSecret = (
            await context.askSecret(
              `  ${how}\n  Paste it here (hidden), then Enter: `,
            )
          ).trim();
        else
          throw new Halt(
            "stopped",
            `${how} Then run: printenv ANTHROPIC_API_KEY | ${cli} coworkers setup --agent claude-code --agent-home ${shellSingleQuote(agentHome)} --model-key-stdin`,
          );
        // The credential is never echoed: only whether it has a known shape.
        if (!saveClaudeCredential(agentHome, modelSecret, owner))
          throw new Halt(
            "stopped",
            "That is no Anthropic API key (sk-ant-api…) or setup-token (sk-ant-oat…). Nothing was saved.",
          );
      }
      credentialNote = `; the agent can read its model credential in ${local(file)}`;
    } else {
      const codexHome = join(agentHome, ".codex");
      // Only whether the login exists: Setup never reads the model credential.
      if (!existsSync(join(codexHome, "auth.json"))) {
        const apiKeyLogin = inferenceHost !== "chatgpt.com";
        const codex = join(agentDir, "node_modules", ".bin", "codex");
        const login = `CODEX_HOME=${shellSingleQuote(codexHome)} ${shellSingleQuote(codex)} login`;
        // Codex reads an API key only from a pipe, never from a terminal.
        const command = apiKeyLogin
          ? `printenv OPENAI_API_KEY | ${login} --with-api-key`
          : login;
        todo(`Codex is not signed in inside the agent home: ${command}`);
        mkdirSync(codexHome, { recursive: true, mode: 0o700 });
        if (!interactive)
          throw new Halt(
            "stopped",
            `Sign Codex in inside the agent home, then run setup again: ${command}${apiKeyLogin ? " (with OPENAI_API_KEY set in that shell)" : ""}`,
          );
        // The person runs the login: Setup launches nothing from the agent
        // folder outside the sandbox and never handles the model key.
        await context.ask(
          `  Sign Codex in inside the agent home. In another terminal run:\n    ${command}${apiKeyLogin ? "\n  (with OPENAI_API_KEY set in that shell)" : ""}\n  Press Enter when it is done. `,
        );
        if (!existsSync(join(codexHome, "auth.json")))
          throw new Halt(
            "stopped",
            `Codex is not signed in yet. Run it, then run setup again: ${command}`,
          );
      }
    }
    // A switch is saved only after the Check step, so a failed check leaves the old agent serving.
    const commit = () =>
      save({
        ...(preserveKey ? { organizationId: orgId, roomId } : {}),
        agent,
        agentDir,
        agentHome,
        inferenceHost,
        // Claude Code has no working folder: the saved one waits for Codex.
        ...(cwd ? { cwd } : {}),
      });
    if (!switching) commit();
    record(
      step,
      "done",
      `${claude ? "Claude Code" : "Codex"} in ${local(agentDir)}, home ${local(agentHome)}${cwd ? `, folder ${local(cwd)}` : ""}, ${inferenceHost}${credentialNote}`,
    );

    // 7. Whether this computer and Core can run it.
    step = "Check";
    if (context.platform !== "darwin")
      record(
        step,
        "waiting",
        "runtime serve runs only on macOS: it starts the agent in a macOS sandbox. Run it on a Mac.",
      );
    else if (!stored) record(step, "waiting", "No key stored to check with.");
    else
      try {
        const runtimeClient = createCoworkerHttpClient({
          apiKey: stored.apiKey,
          fetchImpl: context.fetchImpl,
          apiUrl: runtime.origin,
          network: runtime.named,
        });
        if (expiry() <= context.now())
          throw new Halt(
            check ? "todo" : "stopped",
            "The runtime key expired during setup. Run again with --renew-key to issue a new one.",
          );
        await runtimeClient.get<unknown>(
          "/v1/coworkers/me/chat-runtime",
          signal,
        );
        enabled = true;
        record(step, "done", "Ready");
      } catch (error) {
        const body = asRecord(asRecord(error).body);
        if (body.kind !== "chat_runtime_unavailable") throw error;
        enabled = false;
        record(
          step,
          "waiting",
          "Chat runtimes are switched off on this server (COWORKER_CHAT_RUNTIME_ENABLED). Ask Sokosumi to turn them on; nothing else is left.",
        );
      }
    if (switching) commit();
    switchedAgent = switching && !check;
  } catch (error) {
    const secrets = [stored?.apiKey, modelSecret].filter(
      (value): value is string => Boolean(value),
    );
    if (!(error instanceof Halt))
      throw new Error(redactErrorMessage(error, secrets));
    record(step, error.status, error.message);
    for (const other of STEPS)
      if (!results.some((result) => result.step === other))
        results.push({ step: other, status: "waiting", detail: "" });
    results.sort((a, b) => STEPS.indexOf(a.step) - STEPS.indexOf(b.step));
    // A stop is an error: `--json` callers get it as the one error object.
    if (error.status === "stopped" && !check)
      throw new CliError(
        error.code,
        `Stopped at step ${STEPS.indexOf(step) + 1} of ${STEPS.length} (${step}): ${error.message} Run \`${cli} coworkers setup\` again to continue.`,
      );
    if (json)
      writeJson(stdout, {
        ready: false,
        stoppedAt: step,
        coworkerId: id || null,
        steps: results,
      });
    return;
  }

  const serve =
    context.platform === "darwin"
      ? `${envPrefix}sokosumi runtime serve --coworker-id ${id}${apiFlag}`
      : null;
  const mention = `@coworker:${coworker.slug ?? slugify(name)} hello`;
  if (json)
    writeJson(stdout, {
      ready: enabled === true && context.platform === "darwin",
      chatRuntimeEnabled: enabled,
      coworkerId: id,
      vendorId: vendor.id,
      organizationId: organization.organizationId,
      roomId,
      steps: results,
      next: { serve, mention },
    });
  else
    say(
      [
        "",
        ...(switchedAgent
          ? [
              "The agent changed: stop any running runtime serve and start it again to use it.",
            ]
          : []),
        serve
          ? `Start it now:  ${serve}`
          : "Start it on a Mac: runtime serve runs only on macOS.",
        `Then post in ${roomName}:  ${mention}`,
      ].join("\n"),
    );
}
