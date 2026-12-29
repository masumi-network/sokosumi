import {
  type CoreHttpClient,
  createCoreHttpClient,
  validateOrganizationSlug,
} from "../api/http-client.js";
import {
  type AuthEnvironment,
  type AuthManager,
} from "../auth/auth-manager.js";
import {
  bootstrapCliSession,
  type CliSession,
  requireAuthenticatedSession,
} from "../auth/bootstrap.js";
import { type CliTargetConfig } from "../auth/config.js";
import { redactErrorMessage } from "../error-redaction.js";
import { renderStatusApp, type StatusAppOptions } from "../tui/status-app.js";
import { isNetworkSelectionLocked } from "../tui/status-network.js";
import { type AuthLoginOptions, runAuthLogin } from "./auth-login.js";
import { runAuthLogout } from "./auth-logout.js";
import { runAuthStatus } from "./auth-status.js";
import { type AuthWhoamiResult, runAuthWhoami } from "./auth-whoami.js";
import { runAdminCommand, validateAdminCommand } from "./commands/admin.js";
import { runAgentsCommand } from "./commands/agents.js";
import {
  CLI_COMMAND_CATALOG,
  type CliCommandCatalogEntry,
} from "./commands/catalog.js";
import { runCmoReviewReplaceMedia } from "./commands/cmo-review-replace-media.js";
import { printCommandHelp } from "./commands/command-help.js";
import type { CommandOutput } from "./commands/command-helpers.js";
import { runCoworkersCommand } from "./commands/coworkers.js";
import {
  type CoworkerSetupContext,
  defaultCoworkerSetupContext,
  parseSetupAgent,
  runCoworkersSetup,
} from "./commands/coworkers-setup.js";
import { runDiscoverCommand } from "./commands/discover.js";
import { runEvalsCommand } from "./commands/evals.js";
import { runGenericCommand } from "./commands/generic.js";
import { runJobsCommand } from "./commands/jobs.js";
import { runPostAsBot } from "./commands/post-as-bot.js";
import {
  type RuntimeDependencies,
  runRuntimeCommand,
} from "./commands/runtime.js";
import {
  defaultSkillsContext,
  runSkillsCommand,
  type SkillsContext,
} from "./commands/skills.js";
import { runTasksCommand } from "./commands/tasks.js";
import {
  defaultUpdateContext,
  getCliUpdate,
  runConfigCommand,
  runUpdateCommand,
  runVersionCommand,
  type UpdateContext,
} from "./commands/update.js";
import { runUserFileUpload } from "./commands/user-file-upload.js";
import { runVendorsCommand } from "./commands/vendors.js";
import { runWorkspacesCommand } from "./commands/workspaces.js";
import { buildJsonError, CliError } from "./errors.js";
import {
  formatAllHelp,
  formatGroupHelp,
  formatHelpText,
  formatUnknownCommand,
  helpJson,
  isHelpGroup,
} from "./help.js";
import { CLI_VERSION } from "./metadata.js";
import {
  BOOLEAN_OPTIONS,
  type CliOptions,
  GLOBAL_BOOLEAN_FLAG_BY_TOKEN,
  REPEATED_VALUE_OPTIONS,
  VALUE_OPTIONS,
} from "./option-names.js";

type CliOptionValue = string | string[];

export interface CliDependencies {
  env?: AuthEnvironment;
  stdout?: CommandOutput;
  tuiFn?: (options: StatusAppOptions) => Promise<CliResult> | CliResult;
  authManager?: AuthManager;
  coreClient?: CoreHttpClient;
  loginFn?: AuthLoginOptions["loginFn"];
  readStdin?: () => string;
  runtime?: RuntimeDependencies;
  /** Waits between `evals run --wait` polls; tests pass a stub. */
  evalsSleep?: (ms: number) => Promise<void>;
  /** Version checks and installs; tests pass a stub. Off when tests pass `env`. */
  update?: UpdateContext;
  /** Skill folders and prompts for `skills install`; tests pass a stub. */
  skills?: SkillsContext;
  /** Prompts, vault and programs for `coworkers setup`; tests pass a stub. */
  coworkerSetup?: CoworkerSetupContext;
  /**
   * A person at a terminal: bare `sokosumi` opens the TUI. Otherwise it prints
   * the help overview. Defaults to stdin and stdout being TTYs.
   */
  interactive?: boolean;
}

export interface CliResult {
  help?: true;
  version?: string;
  authenticated?: boolean;
  authMethod?: "oauth" | "api-key" | null;
  apiKeyAvailable?: boolean;
  target?: CliTargetConfig["target"];
  apiUrl?: string;
  expiresAt?: string | null;
  user?: AuthWhoamiResult["user"];
  tui?: boolean;
}

const CORE_COMMAND_SECTIONS = new Set(
  CLI_COMMAND_CATALOG.map((entry) => entry.command.split(" ")[0]).filter(
    (section) =>
      section !== "skills" && section !== "runtime" && section !== "auth",
  ),
);
const COMMAND_ROWS = new Map<string, CliCommandCatalogEntry>(
  CLI_COMMAND_CATALOG.map((entry) => [entry.command, entry]),
);
const GENERIC_ROWS = CLI_COMMAND_CATALOG.filter(
  (entry): entry is Extract<typeof entry, { operation: string }> =>
    "operation" in entry,
);
const GENERIC_COMMANDS =
  "the commands that call one Core operation (see sokosumi help --all)";
interface ParsedArgv {
  positionals: string[];
  options: CliOptions;
}
export function parseArgv(argv: string[]): ParsedArgv {
  const positionals: string[] = [];
  const options: CliOptions = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--") continue;
    // `update --version X` pins a release; elsewhere --version prints this one.
    if (
      positionals[0] === "update" &&
      (token === "--version" || token.startsWith("--version="))
    ) {
      const value =
        token === "--version" ? argv[(index += 1)] : token.slice(10);
      if (!value || value.startsWith("--")) {
        throw new CliError("VALIDATION", "Option --version requires a value");
      }
      options["pin-version"] = value;
      continue;
    }
    if (Object.hasOwn(GLOBAL_BOOLEAN_FLAG_BY_TOKEN, token)) {
      const optionName =
        GLOBAL_BOOLEAN_FLAG_BY_TOKEN[
          token as keyof typeof GLOBAL_BOOLEAN_FLAG_BY_TOKEN
        ];
      options[optionName] = true;
      continue;
    }
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }

    const optionToken = token.slice(2);
    const equalsIndex = optionToken.indexOf("=");
    const name =
      equalsIndex === -1 ? optionToken : optionToken.slice(0, equalsIndex);
    const inlineValue =
      equalsIndex === -1 ? undefined : optionToken.slice(equalsIndex + 1);
    if (BOOLEAN_OPTIONS.has(name)) {
      if (inlineValue !== undefined) {
        throw new CliError(
          "VALIDATION",
          `Option --${name} does not accept a value`,
        );
      }
      options[name] = true;
      continue;
    }
    if (!VALUE_OPTIONS.has(name)) {
      throw new CliError("VALIDATION", `Unknown option: --${name}`);
    }
    const value = inlineValue === undefined ? argv[index + 1] : inlineValue;
    if (value === undefined || value === "" || value.startsWith("--")) {
      throw new CliError("VALIDATION", `Option --${name} requires a value`);
    }
    const optionMap = options as Record<
      string,
      CliOptionValue | boolean | undefined
    >;
    const previous = optionMap[name];
    if (REPEATED_VALUE_OPTIONS.has(name) && previous !== undefined) {
      const values = Array.isArray(previous)
        ? previous
        : typeof previous === "string"
          ? [previous]
          : [];
      optionMap[name] = [...values, value];
    } else {
      optionMap[name] = value;
    }
    if (inlineValue === undefined) index += 1;
  }
  return { positionals, options };
}

function getCoreClient(
  session: CliSession,
  dependencies: CliDependencies,
  agentName: string | undefined,
  organizationSlug?: string,
): CoreHttpClient {
  return (
    dependencies.coreClient ||
    createCoreHttpClient({
      apiUrl: session.config.apiUrl,
      authManager: session.authManager,
      authBaseUrl: session.config.authBaseUrl,
      clientId: session.config.clientId,
      clientSecret: session.config.clientSecret,
      environment: session.env,
      agentName,
      organizationSlug,
      network: session.network,
    })
  );
}

function updateContext(dependencies: CliDependencies): UpdateContext {
  if (dependencies.update) return dependencies.update;
  // Tests that pass env get no registry calls and no writes to the real home.
  return dependencies.env === undefined
    ? defaultUpdateContext()
    : defaultUpdateContext({ SOKOSUMI_NO_UPDATE_CHECK: "1" });
}

function writeJsonError(
  stdout: CommandOutput,
  error: unknown,
  environment?: AuthEnvironment,
): void {
  const knownSecrets = [
    environment?.SOKOSUMI_API_KEY,
    environment?.SOKOSUMI_AUTH_TOKEN,
    environment?.SOKOSUMI_OAUTH_CLIENT_SECRET,
  ].filter((secret): secret is string => Boolean(secret));
  const message = redactErrorMessage(error, knownSecrets);
  stdout.write(`${JSON.stringify(buildJsonError(message, error))}\n`);
}
/** Help for no words (the overview), a group, or one command. */
async function printHelp(
  words: string[],
  options: CliOptions,
  dependencies: CliDependencies,
  stdout: CommandOutput,
): Promise<void> {
  const row = COMMAND_ROWS.get(words.slice(0, 2).join(" "));
  if (row && words.length >= 2) {
    const apiUrl = row.operation
      ? bootstrapCliSession({
          environment: dependencies.env || process.env,
          loadFiles: dependencies.env === undefined,
          preprod: options.preprod,
          preprodDefault: words[0] === "admin",
          apiUrl: options["api-url"],
          authManager: dependencies.authManager,
          // Help prints what main prints, whatever SOKOSUMI_NETWORK holds.
          skipNetwork: true,
        }).config.apiUrl
      : "";
    await printCommandHelp({ row, apiUrl, stdout });
    return;
  }
  const json = (value: object) => `${JSON.stringify(value)}\n`;
  if (words.length === 0) {
    stdout.write(
      options.json
        ? json(helpJson())
        : options.all
          ? formatAllHelp()
          : formatHelpText(),
    );
    return;
  }
  const [group] = words;
  if (words.length === 1 && group && isHelpGroup(group)) {
    stdout.write(options.json ? json(helpJson(group)) : formatGroupHelp(group));
    return;
  }
  const error = new Error(formatUnknownCommand(words));
  if (options.json) writeJsonError(stdout, error);
  throw error;
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  dependencies: CliDependencies = {},
): Promise<CliResult> {
  const stdout = dependencies.stdout || process.stdout;
  let parsed: ParsedArgv;
  try {
    parsed = parseArgv(argv);
  } catch (error) {
    if (argv.includes("--json")) writeJsonError(stdout, error);
    throw error;
  }
  const { positionals, options } = parsed;
  const interactive =
    dependencies.interactive ??
    (process.stdin.isTTY === true && process.stdout.isTTY === true);
  // `sokosumi help ...`, `... --help`, and bare `sokosumi` without a terminal.
  const helpWords =
    positionals[0] === "help"
      ? positionals.slice(1)
      : options.help ||
          (positionals.length === 0 && !interactive && !options.version)
        ? positionals
        : undefined;
  if (helpWords !== undefined) {
    await printHelp(helpWords, options, dependencies, stdout);
    return { help: true };
  }
  const setup = positionals[0] === "coworkers" && positionals[1] === "setup";
  // coworkers setup takes --agent and --yes; every other install flag stays misplaced there.
  const installFlag = (
    ["agent", "skill", "global", "project", "yes"] as const
  ).find(
    (name) =>
      options[name] !== undefined &&
      !(setup && (name === "agent" || name === "yes")),
  );
  const misplaced = options.all
    ? "--all only works with sokosumi help."
    : installFlag &&
        !(positionals[0] === "skills" && positionals[1] === "install")
      ? `--${installFlag} only works with sokosumi skills install${installFlag === "yes" || installFlag === "agent" ? " and coworkers setup" : ""}.`
      : undefined;
  if (misplaced) {
    const error = new Error(misplaced);
    if (options.json) writeJsonError(stdout, error);
    throw error;
  }
  if (
    positionals.length > 0 &&
    (!isHelpGroup(positionals[0]) ||
      (positionals.length === 1 && !COMMAND_ROWS.has(positionals[0])))
  ) {
    const error = new Error(formatUnknownCommand(positionals));
    if (options.json) writeJsonError(stdout, error);
    throw error;
  }
  const genericRow = GENERIC_ROWS.find(
    (entry) => entry.command === positionals.slice(0, 2).join(" "),
  );
  const adminOnboarding = positionals[0] === "admin";

  const commandRow = COMMAND_ROWS.get(positionals.slice(0, 2).join(" "));
  if (options.version) {
    stdout.write(`${CLI_VERSION}\n`);
    return { version: CLI_VERSION };
  }

  if (
    positionals[0] === "coworkers" &&
    ["me", "events", "report-usage"].includes(positionals[1])
  ) {
    // Core answers these only for a Coworker's own key, which only runtime uses.
    const error = new Error(
      `coworkers ${positionals[1]} needs a Coworker's own key. Use sokosumi --preprod runtime ${positionals[1]} --coworker-id COWORKER_ID, with the key from runtime key-import or --api-key-stdin.`,
    );
    if (options.json) writeJsonError(stdout, error);
    throw error;
  }

  const group = positionals[0];
  if (
    positionals.length >= 2 &&
    !commandRow &&
    group !== "runtime" && // runtime names its own commands
    CLI_COMMAND_CATALOG.some((entry) => entry.command.startsWith(`${group} `))
  ) {
    const error = new Error(formatUnknownCommand(positionals));
    if (options.json) writeJsonError(stdout, error);
    throw error;
  }

  if (options.query !== undefined && !genericRow) {
    const error = new Error(`--query is only supported by ${GENERIC_COMMANDS}`);
    if (options.json) writeJsonError(stdout, error);
    throw error;
  }

  if (["update", "version", "config"].includes(positionals[0])) {
    const ctx = updateContext(dependencies);
    try {
      if (positionals[0] === "config") {
        await runConfigCommand(ctx, {
          args: positionals.slice(1),
          stdout,
          json: options.json,
        });
      } else if (positionals.length > 1) {
        throw new Error(`Unexpected argument: ${positionals[1]}`);
      } else if (positionals[0] === "version") {
        await runVersionCommand(ctx, { stdout, json: options.json });
      } else {
        await runUpdateCommand(ctx, {
          stdout,
          json: options.json,
          check: options.check === true,
          version:
            typeof options["pin-version"] === "string"
              ? options["pin-version"]
              : undefined,
        });
      }
      return {};
    } catch (error) {
      if (options.json) writeJsonError(stdout, error);
      throw error;
    }
  }

  if (positionals[0] === "skills") {
    try {
      await runSkillsCommand({
        subcommand: positionals[1],
        args: positionals.slice(2),
        options,
        stdout,
        json: options.json,
        context: dependencies.skills ?? defaultSkillsContext(),
      });
      return {};
    } catch (error) {
      if (options.json) writeJsonError(stdout, error);
      throw error;
    }
  }

  if (
    options.personal &&
    !(
      (positionals[0] === "coworkers" &&
        ["register", "connect"].includes(positionals[1])) ||
      (positionals[0] === "tasks" && positionals[1] === "create") ||
      (positionals[0] === "workspaces" && positionals[1] === "list") ||
      (positionals[0] === "runtime" &&
        ["start", "complete", "run"].includes(positionals[1]))
    )
  ) {
    const error = new Error(
      "--personal supports coworkers register/connect, tasks create, workspaces list, and runtime start/complete/run",
    );
    if (options.json) writeJsonError(stdout, error);
    throw error;
  }

  if (positionals[0] === "runtime") {
    try {
      await runRuntimeCommand({
        positionals,
        options,
        stdout,
        readStdin: dependencies.readStdin,
        // Only chat runtimes read the environment (SOKOSUMI_NETWORK); Task runtimes never do.
        dependencies:
          positionals[1] === "serve" || options.chat
            ? { env: dependencies.env, ...dependencies.runtime }
            : dependencies.runtime,
      });
      return {};
    } catch (error) {
      if (options.json) writeJsonError(stdout, error);
      throw error;
    }
  }

  let organizationSlug: string | undefined;
  try {
    if (
      positionals[0] === "tasks" &&
      (options["organization-id"] !== undefined ||
        options["workspace-id"] !== undefined)
    ) {
      throw new Error(
        "Task commands do not accept --organization-id or --workspace-id. Use --organization-slug WORKSPACE_SLUG.",
      );
    }
    if (
      options.personal &&
      (options["organization-slug"] !== undefined ||
        options["organization-id"] !== undefined ||
        options["workspace-id"] !== undefined)
    )
      throw new Error(
        "--personal cannot be combined with organization or Workspace flags",
      );
    if (options["organization-slug"] !== undefined) {
      if (
        positionals[0] !== "tasks" &&
        positionals[0] !== "jobs" &&
        !genericRow
      ) {
        throw new Error(
          `--organization-slug is only supported by tasks and jobs commands and ${GENERIC_COMMANDS}`,
        );
      }
      organizationSlug = validateOrganizationSlug(options["organization-slug"]);
    }
  } catch (error) {
    if (options.json)
      writeJsonError(stdout, error, dependencies.env || process.env);
    throw error;
  }

  let session: CliSession;
  try {
    if (setup) parseSetupAgent(options);
    session = bootstrapCliSession({
      environment: dependencies.env || process.env,
      loadFiles: dependencies.env === undefined,
      preprod: options.preprod,
      preprodDefault: adminOnboarding,
      apiUrl: options["api-url"],
      authUrl: options["auth-url"],
      clientId: options["client-id"],
      authManager: dependencies.authManager,
      // The status screen names no Network yet (a later slice of ticket 36).
      skipNetwork: positionals.length === 0,
    });
  } catch (error) {
    if (options.json)
      writeJsonError(stdout, error, dependencies.env || process.env);
    throw error;
  }
  const { env, config, targetExplicit, authManager } = session;
  const clientFor = (slug?: string) =>
    getCoreClient(
      session,
      dependencies,
      options["agent-name"] ?? env.SOKOSUMI_AGENT_NAME,
      slug,
    );
  const networkSelectionLocked = isNetworkSelectionLocked(config, {
    preprod: options.preprod,
    apiUrl: options["api-url"],
  });

  try {
    // `sokosumi status`: the status screen in a terminal, plain status otherwise.
    const status = positionals[0] === "status";
    if (status && positionals.length > 1)
      throw new Error(
        `Unexpected argument: ${positionals[1]}. Usage: sokosumi status`,
      );
    if (status && (!interactive || options.json)) {
      return await runAuthStatus({
        env,
        config,
        authManager,
        stdout,
        json: options.json,
        targetExplicit,
        cliVersion: CLI_VERSION,
      });
    }
    if (positionals.length === 0 || status) {
      const tuiFn = dependencies.tuiFn || renderStatusApp;
      return await tuiFn({
        authManager,
        env,
        config,
        clientIdOverride: options["client-id"],
        targetExplicit,
        networkSelectionLocked,
        ...(dependencies.coreClient
          ? { coreClient: dependencies.coreClient }
          : {}),
        loginFn: dependencies.loginFn,
        oauthPort:
          options["oauth-port"] === undefined
            ? undefined
            : Number(options["oauth-port"]),
        oauthTimeoutMs:
          options["oauth-timeout-ms"] === undefined
            ? undefined
            : Number(options["oauth-timeout-ms"]),
      });
    }

    const [section, command, positionalId, ...rest] = positionals;
    if (genericRow?.command === "users file-upload") {
      await requireAuthenticatedSession(session);
      await runUserFileUpload({
        client: clientFor(organizationSlug),
        stdout,
        json: options.json,
        args: positionals.slice(2),
        options,
      });
      return {};
    }
    if (genericRow?.command === "cmo-review replace-media") {
      await requireAuthenticatedSession(session);
      await runCmoReviewReplaceMedia({
        client: clientFor(organizationSlug),
        stdout,
        args: positionals.slice(2),
        options,
      });
      return {};
    }
    if (genericRow?.command === "cmo-review post-as-bot") {
      await requireAuthenticatedSession(session);
      await runPostAsBot({
        client: clientFor(organizationSlug),
        stdout,
        args: positionals.slice(2),
        options,
      });
      return {};
    }
    if (genericRow) {
      await requireAuthenticatedSession(session);
      await runGenericCommand({
        client: clientFor(organizationSlug),
        stdout,
        row: genericRow,
        args: positionals.slice(2),
        options,
      });
      return {};
    }
    if (rest.length > 0) {
      throw new Error(`Unexpected argument: ${rest[0]}`);
    }
    if (adminOnboarding) {
      validateAdminCommand({
        target: config.target,
        subcommand: command,
        positionalId,
        options,
      });
    }
    if (
      CORE_COMMAND_SECTIONS.has(section) ||
      (section === "auth" && command === "whoami" && positionalId === undefined)
    ) {
      await requireAuthenticatedSession(session);
    }
    if (section === "discover" && command === undefined) {
      await runDiscoverCommand({
        client: clientFor(),
        config,
        stdout,
        json: options.json,
      });
      return {};
    }
    if (section === "admin") {
      await runAdminCommand({
        client: clientFor(),
        stdout,
        json: options.json,
        target: config.target,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (section === "evals") {
      await runEvalsCommand({
        client: clientFor(),
        stdout,
        json: options.json,
        subcommand: command,
        positionalId,
        options,
        sleep: dependencies.evalsSleep,
      });
      return {};
    }
    if (section === "agents") {
      await runAgentsCommand({
        client: clientFor(),
        stdout,
        json: options.json,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (setup) {
      if (positionalId !== undefined)
        throw new Error(`Unexpected argument: ${positionalId}`);
      await runCoworkersSetup({
        client: clientFor(),
        clientFor,
        stdout,
        json: options.json === true,
        target: config.target,
        apiUrl: config.apiUrl,
        network: session.network,
        options,
        context: dependencies.coworkerSetup ?? defaultCoworkerSetupContext(),
      });
      return {};
    }
    if (section === "coworkers") {
      await runCoworkersCommand({
        client: clientFor(),
        stdout,
        json: options.json,
        target: config.target,
        apiUrl: config.apiUrl,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (section === "vendors") {
      await runVendorsCommand({
        client: clientFor(),
        stdout,
        json: options.json,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (section === "workspaces") {
      await runWorkspacesCommand({
        client: clientFor(),
        stdout,
        json: options.json,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (section === "tasks") {
      await runTasksCommand({
        client: clientFor(organizationSlug),
        stdout,
        json: options.json,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (section === "jobs") {
      await runJobsCommand({
        client: clientFor(organizationSlug),
        stdout,
        json: options.json,
        subcommand: command,
        positionalId,
        options,
      });
      return {};
    }
    if (
      section === "auth" &&
      command === "whoami" &&
      positionalId === undefined
    ) {
      return await runAuthWhoami({
        client: clientFor(),
        config,
        stdout,
        json: options.json,
        cliUpdate: options.json
          ? getCliUpdate(updateContext(dependencies))
          : undefined,
      });
    }
    if (
      section !== "auth" ||
      (command !== "login" && command !== "logout" && command !== "status") ||
      positionalId !== undefined
    ) {
      throw new Error(
        commandRow
          ? `Unexpected argument: ${positionals[2]}. Usage: sokosumi ${commandRow.command} ${commandRow.usage}`.trimEnd()
          : formatUnknownCommand(positionals),
      );
    }

    if (command === "logout") {
      return await runAuthLogout({
        env,
        config,
        authManager,
        stdout,
        json: options.json,
      });
    }
    if (command === "status") {
      return await runAuthStatus({
        env,
        config,
        authManager,
        stdout,
        json: options.json,
        targetExplicit,
      });
    }

    return await runAuthLogin({
      ...dependencies,
      env,
      config,
      targetExplicit,
      authBaseUrl: options["auth-url"],
      clientId: options["client-id"],
      port:
        options["oauth-port"] === undefined
          ? undefined
          : Number(options["oauth-port"]),
      timeoutMs:
        options["oauth-timeout-ms"] === undefined
          ? undefined
          : Number(options["oauth-timeout-ms"]),
      apiKeyStdin: options["api-key-stdin"],
      json: options.json,
      authManager,
      stdout,
    });
  } catch (error) {
    if (options.json) writeJsonError(stdout, error, env);
    throw error;
  }
}
