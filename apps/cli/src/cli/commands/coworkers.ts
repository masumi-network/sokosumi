import type { CoworkerWorkspaceAccess } from "../../api/models/coworker-workspace-access.js";
import { asRecord } from "../../api/models/parse-helpers.js";
import { hasPlatformAdminRole } from "../../api/models/user-identity.js";
import { findAdminUserByEmail } from "../../api/services/admin-workspace-service.js";
import {
  createCoworker,
  createCoworkerApiKey,
  fetchCoworker,
  fetchCoworkers,
  grantCoworkerWorkspaceAccess,
  updateCoworker,
} from "../../api/services/coworker-service.js";
import {
  ensurePersonalWorkspace,
  verifyPersonalWorkspace,
} from "../../api/services/personal-workspace-service.js";
import { fetchUserIdentity } from "../../api/services/user-identity-service.js";
import { fetchVendorMemberships } from "../../api/services/vendor-service.js";
import type { CliTargetConfig } from "../../auth/config.js";
import { selectCoworkerWorkspaceTarget } from "../coworker-workspace-target.js";
import { CliError, classifyError } from "../errors.js";
import { requireAdministeredVendorForRegistration } from "../registration-authority.js";
import {
  applyListFilters,
  type CommandContext,
  type CommandOptions,
  maskSecret,
  mergeChannels,
  normalizeCapabilities,
  option,
  optionBoolean,
  optionString,
  parseChannels,
  parseInteger,
  parsePositiveInteger,
  readOptionalJsonObject,
  truncate,
  writeJson,
  writeText,
} from "./command-helpers.js";

const PENDING_KEY_GUIDANCE =
  "A runtime key identifies this Coworker. It does not grant access to the pending Workspace.";
const TERMINAL_ACCESS_MESSAGE = "Cannot re-request after deny/revoke";

export interface CoworkersCommandContext extends CommandContext {
  target?: CliTargetConfig["target"];
  apiUrl?: CliTargetConfig["apiUrl"];
  subcommand?: string;
  positionalId?: string;
  options?: CommandOptions;
}

/** The command prefix that reaches the same Core: `--preprod` on the old Preprod host, `--api-url` on any other. */
function cliPrefix(
  target: CoworkersCommandContext["target"],
  apiUrl: string | undefined,
): string {
  if (target === "preprod") return "sokosumi --preprod";
  if (target === "custom" && apiUrl) return `sokosumi --api-url ${apiUrl}`;
  return "sokosumi";
}

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CHAT_KEY_DAYS = 30;
/** Core refuses a chat runtime key that lives longer (`CHAT_RUNTIME_KEY_MAX_DAYS`). */
const MAX_CHAT_KEY_DAYS = 365;

/**
 * `--chat-runtime-owner me|none|USER_ID|EMAIL` as Core's
 * `chatRuntimeOwnerUserId`. An email is looked up with the admin user search,
 * so only platform admins name someone by email.
 */
async function resolveChatRuntimeOwner(
  client: CommandContext["client"],
  options: CommandOptions | undefined,
  signal: AbortSignal | undefined,
  allowNone: boolean,
): Promise<string | null | undefined> {
  const value = optionString(options, "chat-runtime-owner")?.trim();
  if (value === undefined) return undefined;
  if (value === "none") {
    if (!allowNone)
      throw new Error("--chat-runtime-owner none only applies to an update");
    return null;
  }
  if (value === "me") return (await fetchUserIdentity(client, signal)).id;
  if (value.includes("@"))
    return (await findAdminUserByEmail(client, value, signal)).id;
  if (!value)
    throw new Error(
      "--chat-runtime-owner takes me, none, a user ID or an email",
    );
  return value;
}

/**
 * The key's `expiresAt`: `--key-days N` or `--api-key-expires-at ISO`. A chat
 * runtime key always expires, in 30 days unless chosen, at most 365.
 */
function apiKeyExpiry(
  options: CommandOptions | undefined,
  chat: boolean,
  now = Date.now(),
): string | undefined {
  const at = optionString(options, "api-key-expires-at");
  const days = parsePositiveInteger(option(options, "key-days"), "--key-days");
  if (at !== undefined && days !== undefined)
    throw new Error("Use --key-days or --api-key-expires-at, not both");
  if (chat && days !== undefined && days > MAX_CHAT_KEY_DAYS)
    throw new Error(
      `A chat runtime key lives at most ${MAX_CHAT_KEY_DAYS} days (--key-days ${MAX_CHAT_KEY_DAYS})`,
    );
  if (days !== undefined) return new Date(now + days * DAY_MS).toISOString();
  if (at !== undefined) return at;
  return chat
    ? new Date(now + DEFAULT_CHAT_KEY_DAYS * DAY_MS).toISOString()
    : undefined;
}

/**
 * Next steps for a Coworker its owner's own `runtime serve` answers, from
 * connect on, or from adding it to a channel once connected. Chat runtimes
 * never use the old Preprod host.
 */
function chatRuntimeNextSteps(
  cli: string,
  coworkerId: string,
  vendorId: string,
  connected = false,
): string[] {
  const runtime = cli.startsWith("sokosumi --preprod") ? "sokosumi" : cli;
  const steps = [
    `${cli} coworkers connect ${coworkerId} --vendor-id ${vendorId} --workspace-id ORGANIZATION_ID`,
    `${cli} chats add-members ROOM_ID --input-json '{"coworkerIds":["${coworkerId}"]}'`,
    `${cli} coworkers api-key ${coworkerId} --chat-room-id ROOM_ID --json | ${runtime} runtime key-import --chat --coworker-id ${coworkerId} --api-key-stdin`,
    `${runtime} runtime serve --coworker-id ${coworkerId} --acp AGENT --cwd DIR --agent-home DIR --allow-inference-host HOST`,
  ].slice(connected ? 1 : 0);
  return [
    "Next, in this order:",
    ...steps.map((step, index) => `  ${index + 1}. ${step}`),
    "The key lasts 30 days; --key-days N (at most 365) chooses longer.",
  ];
}

function rethrowCoworkerCreationError(
  error: unknown,
  vendorId: string,
  cli: string,
  connectionOptions = "--workspace-id ORGANIZATION_ID",
): never {
  const failure = error instanceof Error ? error : new Error(String(error));
  const status = "status" in failure ? failure.status : undefined;
  if (status === 403) {
    const body = "body" in failure ? asRecord(failure.body) : {};
    const guidance = [
      `Check the signed-in account with \`${cli} auth whoami --json\`.`,
    ];
    if (body.message === "Admin access required") {
      guidance.push(
        "Core denied private Coworker creation. Ask the organizer or a Sokosumi platform admin to check Vendor authority and deployed self-service support.",
        `Send Vendor ${vendorId} and your final Coworker name to the organizer.`,
        `After you receive a Coworker ID, run \`${cli} coworkers connect COWORKER_ID --vendor-id ${vendorId} ${connectionOptions}\`.`,
        `Then create its runtime key with \`${cli} coworkers api-key COWORKER_ID --json\`.`,
      );
    }
    failure.message = `${failure.message}\n${guidance.join("\n")}`;
  } else if (typeof status !== "number" || status < 400 || status >= 500) {
    failure.message += ` Creation may have succeeded. Inspect \`${cli} coworkers list --scope all\` before retrying.`;
  }
  throw failure;
}

function rethrowWorkspaceAccessError(
  error: unknown,
  coworkerId: string,
): never {
  if (
    error instanceof Error &&
    "status" in error &&
    error.status === 400 &&
    "body" in error &&
    asRecord(error.body).message === TERMINAL_ACCESS_MESSAGE
  )
    throw new Error(
      `Coworker ${coworkerId} Workspace access was denied or revoked. Keep this Coworker ID. Ask a Workspace owner or admin to restore access. Do not register again.`,
    );
  throw error;
}

async function buildPayload(
  options: CommandOptions | undefined,
  command: "register" | "provision" | "update",
): Promise<Record<string, unknown>> {
  const update = command === "update";
  const metadata = await readOptionalJsonObject(
    option(options, "metadata-json"),
    option(options, "metadata-file"),
    "metadata",
  );
  const channels = parseChannels(option(options, "channel"));
  const payload: Record<string, unknown> = {};
  const vendorId = optionString(options, "vendor-id")?.trim();
  if (update && vendorId !== undefined)
    throw new Error(
      "--vendor-id is only supported for `coworkers register` or `coworkers provision`",
    );
  if (!update) {
    if (!vendorId) {
      throw new Error(
        command === "provision"
          ? "vendor id is required for `coworkers provision`. Ask the developer for their Vendor ID."
          : "vendor id is required for `coworkers register` (create one first with `sokosumi vendors create --name NAME --slug SLUG`)",
      );
    }
    payload.vendorId = vendorId;
  }
  const values: [string, string][] = [
    ["name", "name"],
    ["caption", "caption"],
    ["company", "company"],
    ["companyLogo", "company-logo"],
    ["url", "url"],
    ["baseURL", "base-url"],
    ["description", "description"],
    ["image", "image"],
  ];
  for (const [key, name] of values) {
    const value = optionString(options, name);
    if (value !== undefined && (!update || key !== "name" || value !== ""))
      payload[key] = value;
  }
  const priority = parseInteger(option(options, "priority"), "--priority");
  if (priority !== undefined) payload.priority = priority;
  const rawCapabilities = option(options, "capability");
  if (rawCapabilities !== undefined)
    payload.capabilities = normalizeCapabilities(rawCapabilities);
  const mergedMetadata = mergeChannels(metadata, channels);
  if (mergedMetadata !== undefined) payload.metadata = mergedMetadata;
  if (!update && (typeof payload.name !== "string" || !payload.name.trim())) {
    throw new Error("name is required");
  }
  return payload;
}

function printCoworkerList(
  stdout: CommandContext["stdout"],
  coworkers: readonly unknown[],
): void {
  if (!coworkers.length) {
    writeText(stdout, ["No coworkers matched."]);
    return;
  }
  const lines = ["Coworkers"];
  for (const raw of coworkers) {
    const coworker = asRecord(raw);
    const capabilities =
      Array.isArray(coworker.capabilities) && coworker.capabilities.length
        ? coworker.capabilities.join(", ")
        : "none";
    lines.push(
      `${String(coworker.name || "Unnamed Coworker")} [${String(coworker.id || "unknown")}]`,
    );
    lines.push(`  capabilities: ${capabilities}`);
    if (coworker.company) lines.push(`  company: ${String(coworker.company)}`);
    if (coworker.baseURL) lines.push(`  baseURL: ${String(coworker.baseURL)}`);
    const channels = asRecord(coworker.metadata).channels;
    if (channels && typeof channels === "object" && !Array.isArray(channels)) {
      const values = Object.entries(channels)
        .map(([provider, value]) => `${provider}=${String(value)}`)
        .join(", ");
      if (values) lines.push(`  channels: ${values}`);
    }
    if (coworker.description)
      lines.push(`  description: ${truncate(coworker.description, 140)}`);
  }
  writeText(stdout, lines);
}

function printCoworker(
  stdout: CommandContext["stdout"],
  coworker: unknown,
  heading = "",
): void {
  const value = asRecord(coworker);
  const channels = asRecord(value.metadata).channels;
  const channelText =
    channels && typeof channels === "object" && !Array.isArray(channels)
      ? Object.entries(channels)
          .map(([provider, item]) => `${provider}=${String(item)}`)
          .join(", ")
      : "";
  writeText(stdout, [
    heading ||
      `${String(value.name || "Unnamed Coworker")} [${String(value.id || "unknown")}]`,
    value.baseURL ? `baseURL: ${String(value.baseURL)}` : undefined,
    Array.isArray(value.capabilities) && value.capabilities.length
      ? `capabilities: ${value.capabilities.join(", ")}`
      : undefined,
    channelText ? `channels: ${channelText}` : undefined,
  ]);
}

export async function runCoworkersCommand({
  client,
  stdout,
  json = false,
  signal,
  target,
  apiUrl,
  subcommand,
  positionalId,
  options,
}: CoworkersCommandContext): Promise<void> {
  const command = subcommand || "list";
  const cli = cliPrefix(target, apiUrl);
  if (command === "list") {
    const limit = parsePositiveInteger(option(options, "limit"), "--limit");
    const capabilities = normalizeCapabilities(option(options, "capability"));
    const { coworkers } = await fetchCoworkers(
      client,
      { scope: optionString(options, "scope"), capabilities },
      signal,
    );
    const filtered = applyListFilters(coworkers, {
      search: option(options, "search"),
      limit,
      fields: (item) => {
        const value = asRecord(item);
        return [
          value.id,
          value.slug,
          value.name,
          value.company,
          value.caption,
          value.description,
          ...(Array.isArray(value.capabilities) ? value.capabilities : []),
        ];
      },
    });
    if (json) writeJson(stdout, { coworkers: filtered });
    else printCoworkerList(stdout, filtered);
    return;
  }
  if (command === "provision") {
    if (optionBoolean(options, "personal"))
      throw new Error(
        "Use --personal with coworkers register or connect, not provision",
      );
    if (option(options, "workspace-id") !== undefined) {
      throw new Error(
        "Use `coworkers connect` to grant Workspace access after provisioning. Omit --workspace-id here.",
      );
    }
    if (optionBoolean(options, "create-api-key")) {
      throw new Error(
        "The developer creates their runtime key with `coworkers api-key COWORKER_ID --json`. Omit --create-api-key here.",
      );
    }
    const payload = await buildPayload(options, "provision");
    const vendorId = String(payload.vendorId);
    const owner = await resolveChatRuntimeOwner(client, options, signal, false);
    if (owner) payload.chatRuntimeOwnerUserId = owner;
    const user = await fetchUserIdentity(client, signal);
    const isPlatformAdmin = hasPlatformAdminRole(user);
    if (!isPlatformAdmin) {
      const { vendors } = await fetchVendorMemberships(client, signal);
      requireAdministeredVendorForRegistration(vendors, vendorId);
    }
    let coworker: Awaited<ReturnType<typeof createCoworker>>["coworker"];
    let isWhitelisted: unknown;
    try {
      const created = await createCoworker(client, payload, signal);
      coworker = created.coworker;
      isWhitelisted = asRecord(created.response.data).isWhitelisted;
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith("Invalid vendor response:")
      ) {
        throw new Error(
          `Core returned an invalid Coworker Vendor. Creation may have succeeded. Inspect \`${cli} coworkers list --scope all\` before retrying.`,
        );
      }
      rethrowCoworkerCreationError(error, vendorId, cli);
    }
    if (!coworker.id?.trim()) {
      throw new Error(
        `Core returned no Coworker ID. Creation may have succeeded. Check \`${cli} coworkers list --scope all\` before retrying.`,
      );
    }
    if (coworker.vendor?.id !== vendorId) {
      throw new Error(
        `Core returned Coworker ${coworker.id}, but its Vendor does not match ${vendorId}. Creation may have succeeded. Inspect Coworker ${coworker.id} with \`${cli} coworkers list --scope all\` before retrying.`,
      );
    }
    if (isWhitelisted !== false) {
      throw new Error(
        `Core returned Coworker ${coworker.id}, but its private approval state could not be confirmed. Creation may have succeeded. Inspect Coworker ${coworker.id} before retrying.`,
      );
    }
    if (json)
      writeJson(stdout, {
        coworker,
        handoff: { coworkerId: coworker.id, vendorId },
      });
    else if (coworker.chatRuntimeOwnerUserId)
      writeText(stdout, [
        `Provisioned ${coworker.name} [${coworker.id}] under Vendor ${vendorId}. Runtime owner: ${coworker.chatRuntimeOwnerUserId === user.id ? "you" : coworker.chatRuntimeOwnerUserId}.`,
        ...chatRuntimeNextSteps(cli, coworker.id, vendorId),
      ]);
    else
      writeText(stdout, [
        isPlatformAdmin ? "Admin step complete." : "Private Coworker created.",
        `Provisioned ${coworker.name} [${coworker.id}] under Vendor ${vendorId}.`,
        isPlatformAdmin
          ? `Give Coworker ID ${coworker.id} and Vendor ID ${vendorId} to the developer.`
          : `Keep Coworker ID ${coworker.id} and Vendor ID ${vendorId} for connection.`,
        "Developer: confirm your account, select a Workspace, then connect and check Seat eligibility:",
        `  ${cli} auth whoami --json`,
        `  ${cli} workspaces list`,
        `  ${cli} coworkers connect ${coworker.id} --vendor-id ${vendorId} --workspace-id ORGANIZATION_ID`,
        `  ${cli} workspaces check ORGANIZATION_ID`,
        "Operator: create the runtime key in a trusted terminal:",
        `  ${cli} coworkers api-key ${coworker.id} --json`,
        "Send the key to the agent host through secure stdin.",
      ]);
    return;
  }
  if (command === "register") {
    // Core gives a non-admin's Coworker only a key per channel (`--chat-room-id`).
    if (
      optionBoolean(options, "create-api-key") &&
      !hasPlatformAdminRole(await fetchUserIdentity(client, signal))
    ) {
      throw new Error(
        `Your own runtime answers this Coworker, so its key belongs to one channel. Omit --create-api-key; after register and \`${cli} chats add-members\`, run \`${cli} coworkers api-key COWORKER_ID --chat-room-id ROOM_ID --json\`.`,
      );
    }
    const workspace = await selectCoworkerWorkspaceTarget(
      client,
      options,
      signal,
    );
    const payload = await buildPayload(options, "register");
    const vendorId = String(payload.vendorId);
    const owner = await resolveChatRuntimeOwner(client, options, signal, false);
    if (owner) payload.chatRuntimeOwnerUserId = owner;
    const { vendors } = await fetchVendorMemberships(client, signal);
    requireAdministeredVendorForRegistration(vendors, vendorId);
    if (optionBoolean(options, "personal"))
      await ensurePersonalWorkspace(client, signal);
    let coworker: Awaited<ReturnType<typeof createCoworker>>["coworker"];
    try {
      ({ coworker } = await createCoworker(client, payload, signal));
    } catch (error) {
      rethrowCoworkerCreationError(
        error,
        vendorId,
        cli,
        workspace.connectionOptions,
      );
    }
    const coworkerId = String(asRecord(coworker).id || "");
    let workspaceAccess: CoworkerWorkspaceAccess;
    try {
      ({ access: workspaceAccess } = await grantCoworkerWorkspaceAccess(
        client,
        coworkerId,
        workspace.target,
        signal,
      ));
    } catch (error) {
      throw new Error(
        `Coworker ${coworkerId} was created, but Workspace access could not be confirmed. Retry with \`${cli} coworkers connect ${coworkerId} --vendor-id ${vendorId} ${workspace.connectionOptions}\`. Cause: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (!["GRANTED", "PENDING"].includes(workspaceAccess.status)) {
      throw new Error(
        `Coworker ${coworkerId} was created, but Workspace access is ${workspaceAccess.status}. Keep this Coworker ID. A Workspace owner or admin must resolve the access state. Do not register again.`,
      );
    }
    if (optionBoolean(options, "personal")) {
      try {
        if (workspaceAccess.coworkerId !== coworkerId)
          throw new Error("Core returned access for a different Coworker");
        await verifyPersonalWorkspace(
          client,
          workspaceAccess.workspaceId,
          signal,
        );
      } catch (error) {
        const message = `Coworker ${coworkerId} was created, but personal Workspace access could not be confirmed. Do not register again. Inspect access, then retry with \`${cli} coworkers connect ${coworkerId} --vendor-id ${vendorId} --personal\`.`;
        const { code, status } = classifyError(error);
        throw status === undefined
          ? new CliError(code, message)
          : Object.assign(new Error(message), { status });
      }
    }
    let apiKey: unknown = null;
    if (optionBoolean(options, "create-api-key")) {
      try {
        const result = await createCoworkerApiKey(
          client,
          coworkerId,
          {
            name: optionString(options, "api-key-name"),
            expiresAt: optionString(options, "api-key-expires-at"),
          },
          signal,
        );
        apiKey = result.apiKey;
      } catch (error) {
        throw new Error(
          `Coworker ${coworkerId} exists with Workspace access ${workspaceAccess.status} for ${workspace.name || workspace.organizationId}, but API key creation could not be confirmed. Do not register again. If you did not receive a usable key, run \`${cli} coworkers api-key ${coworkerId} --json\` to create one. Cause: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (json) writeJson(stdout, { coworker, workspaceAccess, apiKey });
    else {
      const coworkerValue = asRecord(coworker);
      writeText(stdout, [
        workspaceAccess.status === "PENDING"
          ? `Workspace approval requested for Coworker ${coworkerId}. Access ID: ${workspaceAccess.id}. Keep this Coworker ID. Do not register again.`
          : `Registered coworker ${String(coworkerValue.name || coworkerValue.id)} [${coworkerId}] in Workspace ${workspace.name || workspace.organizationId} [${workspaceAccess.workspaceId}]`,
        workspaceAccess.status === "PENDING"
          ? `Wait for a Workspace owner or admin to approve access. Then retry \`${cli} coworkers connect ${coworkerId} --vendor-id ${vendorId} ${workspace.connectionOptions}\`.`
          : undefined,
        workspaceAccess.status === "PENDING" ? PENDING_KEY_GUIDANCE : undefined,
        coworkerValue.baseURL
          ? `baseURL: ${String(coworkerValue.baseURL)}`
          : undefined,
        Array.isArray(coworkerValue.capabilities)
          ? `capabilities: ${coworkerValue.capabilities.join(", ")}`
          : undefined,
        asRecord(apiKey).token
          ? `coworker api key: ${maskSecret(asRecord(apiKey).token)}`
          : undefined,
        asRecord(apiKey).token
          ? "WARNING: Token is partially masked in text output. Use --json to retrieve the full token."
          : undefined,
        asRecord(apiKey).token
          ? "Store this token securely. It is only returned once."
          : undefined,
      ]);
    }
    return;
  }
  if (command === "connect") {
    const coworkerId = positionalId || optionString(options, "coworker-id");
    if (!coworkerId)
      throw new Error(
        "coworker id is required for `coworkers connect`. Use the ID returned by `coworkers provision` or `coworkers register`.",
      );
    const vendorId = optionString(options, "vendor-id")?.trim();
    if (!vendorId)
      throw new Error(
        `vendor id is required for \`coworkers connect\`. Run \`${cli} vendors me\` to find the Vendor you administer.`,
      );
    const workspace = await selectCoworkerWorkspaceTarget(
      client,
      options,
      signal,
    );
    const { vendors } = await fetchVendorMemberships(client, signal);
    requireAdministeredVendorForRegistration(vendors, vendorId);
    // As its manager: the read names the runtime owner.
    const { coworker } = await fetchCoworker(client, coworkerId, signal, {
      scope: "owned",
    });
    if (!coworker.vendor) {
      throw new Error(
        `Core could not verify the Vendor for Coworker ${coworkerId}. Workspace access was not requested. Ask the organizer to check the Coworker record.`,
      );
    }
    if (coworker.vendor.id !== vendorId) {
      throw new Error(
        `Coworker ${coworkerId} belongs to Vendor ${coworker.vendor.id}, but --vendor-id selected ${vendorId}. Check the Coworker ID and Vendor ID with the organizer before retrying.`,
      );
    }
    if (optionBoolean(options, "personal"))
      await ensurePersonalWorkspace(client, signal);
    let access: CoworkerWorkspaceAccess;
    try {
      ({ access } = await grantCoworkerWorkspaceAccess(
        client,
        coworkerId,
        workspace.target,
        signal,
      ));
    } catch (error) {
      rethrowWorkspaceAccessError(error, coworkerId);
    }
    if (!["GRANTED", "PENDING"].includes(access.status)) {
      throw new Error(
        `Coworker ${coworkerId} Workspace access is ${access.status}. Keep this Coworker ID. A Workspace owner or admin must resolve the access state. Do not register again.`,
      );
    }
    if (optionBoolean(options, "personal")) {
      if (access.coworkerId !== coworkerId)
        throw new Error(
          "Core returned access for a different Coworker. Inspect access before retrying.",
        );
      await verifyPersonalWorkspace(client, access.workspaceId, signal);
    }
    // Only the runtime owner keys it for a channel; Task keys go to an operator.
    const chatSteps =
      coworker.chatRuntimeOwnerUserId !== null &&
      coworker.chatRuntimeOwnerUserId ===
        (await fetchUserIdentity(client, signal)).id;
    const operatorSteps = !chatSteps || coworker.capabilities.includes("tasks");
    if (json) writeJson(stdout, { coworkerId, workspaceAccess: access });
    else if (chatSteps && !operatorSteps && access.status !== "PENDING")
      writeText(stdout, [
        `Connected coworker ${coworkerId} to Workspace ${workspace.name || workspace.organizationId} [${access.workspaceId}]`,
        ...chatRuntimeNextSteps(cli, coworkerId, vendorId, true),
      ]);
    else
      writeText(stdout, [
        access.status === "PENDING"
          ? `Workspace approval requested for Coworker ${coworkerId}. Access ID: ${access.id}. Keep this Coworker ID. Do not register again.`
          : `Connected coworker ${coworkerId} to Workspace ${workspace.name || workspace.organizationId} [${access.workspaceId}]`,
        access.status === "PENDING"
          ? `Wait for a Workspace owner or admin to approve access. Then retry \`${cli} coworkers connect ${coworkerId} --vendor-id ${vendorId} ${workspace.connectionOptions}\`.`
          : workspace.organizationId === null
            ? `Next: ${cli} tasks create --personal --coworker-id ${coworkerId} --description DESCRIPTION --status READY`
            : `Next: ${cli} workspaces check ${workspace.organizationId}`,
        access.status === "PENDING" ? PENDING_KEY_GUIDANCE : undefined,
        operatorSteps
          ? `Then ask the operator to configure the key on the agent host with \`sokosumi runtime key-import --coworker-id ${coworkerId} --api-key-stdin\`.`
          : undefined,
        operatorSteps
          ? "The operator supplies the Coworker key through secure stdin."
          : undefined,
        ...(chatSteps && operatorSteps && access.status !== "PENDING"
          ? chatRuntimeNextSteps(cli, coworkerId, vendorId, true)
          : []),
      ]);
    return;
  }
  if (command === "update") {
    const id = positionalId || optionString(options, "id");
    if (!id) throw new Error("coworker id is required for `coworkers update`");
    const payload = await buildPayload(options, "update");
    const owner = await resolveChatRuntimeOwner(client, options, signal, true);
    if (owner !== undefined) payload.chatRuntimeOwnerUserId = owner;
    const { coworker } = await updateCoworker(client, id, payload, signal);
    if (json) writeJson(stdout, { coworker });
    else
      printCoworker(
        stdout,
        coworker,
        `Updated coworker ${String(asRecord(coworker).name || asRecord(coworker).id)} [${String(asRecord(coworker).id)}]`,
      );
    return;
  }
  if (command === "api-key") {
    const id = positionalId || optionString(options, "id");
    if (!id) throw new Error("coworker id is required for `coworkers api-key`");
    if (option(options, "name") !== undefined)
      throw new Error(
        "`coworkers api-key` names the key with --api-key-name NAME, not --name",
      );
    const chatRoomId = optionString(options, "chat-room-id")?.trim();
    if (chatRoomId === "")
      throw new Error(
        "--chat-room-id needs the Room ID of an internal channel",
      );
    const { apiKey } = await createCoworkerApiKey(
      client,
      id,
      {
        name: optionString(options, "api-key-name"),
        expiresAt: apiKeyExpiry(options, chatRoomId !== undefined),
        ...(chatRoomId !== undefined && { chatRoomId }),
      },
      signal,
    );
    if (json) writeJson(stdout, { coworkerId: id, apiKey });
    else
      writeText(stdout, [
        chatRoomId
          ? `Created chat runtime key for coworker ${id} in Room ${chatRoomId}`
          : `Created API key for coworker ${id}`,
        asRecord(apiKey).name
          ? `name: ${String(asRecord(apiKey).name)}`
          : undefined,
        asRecord(apiKey).expiresAt
          ? `expires: ${String(asRecord(apiKey).expiresAt)}`
          : undefined,
        `token: ${maskSecret(asRecord(apiKey).token)}`,
        "WARNING: Token is partially masked in text output. Use --json to retrieve the full token.",
        "Store this token securely. It is only returned once.",
      ]);
    return;
  }
  throw new Error(`Unknown coworkers subcommand: ${command}`);
}
