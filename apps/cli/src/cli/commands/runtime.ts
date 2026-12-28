import { closeSync, openSync, readSync } from "node:fs";
import { createCoworkerHttpClient } from "../../api/http-client.js";
import { asRecord } from "../../api/models/parse-helpers.js";
import { verifyPersonalWorkspace } from "../../api/services/personal-workspace-service.js";
import {
  createTaskX402Job,
  type X402JobHire,
} from "../../api/services/x402-job-service.js";
import type { CredentialStore } from "../../auth/secure-store.js";
import {
  executeHermesTask,
  preflightHermesRuntime,
} from "../../coworker/hermes-runtime.js";
import {
  parseRuntimeKeyInput,
  type RuntimeCredential,
  readRuntimeCredential,
  saveRuntimeCredential,
} from "../../coworker/runtime-credentials.js";
import {
  completeRuntimeTask,
  executeRuntimeTask,
  startRuntimeTask,
} from "../../coworker/runtime-task.js";
import { redactErrorMessage, redactSensitive } from "../../error-redaction.js";
import {
  type ChatRuntimeDependencies,
  runChatRuntimeCommand,
} from "./chat-runtime.js";
import {
  type CommandOptions,
  type CommandOutput,
  optionString,
  parsePositiveInteger,
  readJsonObject,
  writeJson,
} from "./command-helpers.js";
import {
  readX402JobRequest,
  runX402Hire,
  X402_HIRE_OPTIONS,
} from "./x402-hire.js";

export interface RuntimeDependencies extends ChatRuntimeDependencies {
  fetchImpl?: typeof fetch;
  execute?: typeof executeHermesTask;
  preflight?: typeof preflightHermesRuntime;
  credentialStore?: CredentialStore<RuntimeCredential>;
}

const COMMON_OPTIONS = new Set([
  "preprod",
  "json",
  "api-key-stdin",
  "coworker-id",
  "organization-id",
  "personal",
]);
const RUN_OPTIONS = new Set([
  "provider",
  "model",
  "hermes-path",
  "hermes-home",
  "runtime-directory",
  "timeout-ms",
]);
const COMPLETE_OPTIONS = new Set(["result-file"]);
const USAGE_OPTIONS = new Set(["input-json", "input-file"]);
const EVENTS_OPTIONS = new Set(["limit", "cursor"]);
const X402_OPTIONS = new Set<string>(["agent-id", ...X402_HIRE_OPTIONS]);
const TASK_COMMANDS = ["start", "complete", "run", "receipt", "x402-hire"];
/** Task commands where the Task, not --organization-id, selects the Workspace. */
const TASK_SCOPED_COMMANDS = ["receipt", "x402-hire"];
/** Commands on the Coworker itself: Core answers them only for its own key. */
const SELF_COMMANDS = ["me", "events", "report-usage"];
const NO_TASK_COMMANDS = ["key-import", ...SELF_COMMANDS];
const NO_OPTIONS = new Set<string>();

function readBoundedInput(fd: number, limit: number): string {
  const buffer = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < buffer.length) {
    const count = readSync(fd, buffer, size, buffer.length - size, null);
    if (count === 0) break;
    size += count;
  }
  if (size > limit) throw new Error("Runtime input exceeds the size limit");
  return new TextDecoder("utf-8", { fatal: true }).decode(
    buffer.subarray(0, size),
  );
}

function readRuntimeStdin(signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      input.off("data", onData);
      input.off("end", onEnd);
      input.off("error", onError);
      input.off("close", onClose);
      signal.removeEventListener("abort", onAbort);
      input.pause();
    };
    const fail = (message: string) => {
      cleanup();
      reject(new Error(message));
    };
    const onData = (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > 16_384) {
        fail("Runtime input exceeds the size limit");
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = () => {
      cleanup();
      try {
        resolve(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Buffer.concat(chunks),
          ),
        );
      } catch {
        reject(new Error("Runtime key input must contain valid UTF-8 text"));
      }
    };
    const onError = () => fail("Could not read runtime key input");
    const onClose = () => fail("Runtime key input closed before completion");
    const onAbort = () => fail("Runtime key input was aborted or timed out");
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    input.once("end", onEnd);
    input.once("error", onError);
    input.once("close", onClose);
    input.on("data", onData);
  });
}

function requiredOption(options: CommandOptions, name: string): string {
  const value = optionString(options, name)?.trim();
  if (!value) throw new Error(`runtime requires --${name}`);
  return value;
}

function readRuntimeFile(path: string, limit: number, message: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(path, "r");
    return readBoundedInput(fd, limit);
  } catch {
    throw new Error(message);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function runRuntimeCommand({
  positionals,
  options,
  stdout,
  readStdin,
  dependencies = {},
}: {
  positionals: string[];
  options: CommandOptions;
  stdout: CommandOutput;
  readStdin?: () => string | Promise<string>;
  dependencies?: RuntimeDependencies;
}): Promise<void> {
  const [, command, taskId, ...rest] = positionals;
  if (command === "serve" || (command === "key-import" && options.chat)) {
    if (taskId !== undefined || rest.length)
      throw new Error(`runtime ${command} takes no Task ID`);
    const coworkerId = requiredOption(options, "coworker-id");
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    process.once("SIGTERM", abort);
    try {
      await runChatRuntimeCommand({
        command,
        options,
        stdout,
        coworkerId,
        dependencies,
        signal: controller.signal,
        readKey: async () => {
          if (!readStdin && process.stdin.isTTY)
            throw new Error(
              "Pipe a Coworker key into stdin; do not put secrets in command arguments",
            );
          return parseRuntimeKeyInput(
            await (readStdin
              ? readStdin()
              : readRuntimeStdin(
                  AbortSignal.any([
                    controller.signal,
                    AbortSignal.timeout(30_000),
                  ]),
                )),
            coworkerId,
          );
        },
      });
    } finally {
      process.off("SIGINT", abort);
      process.off("SIGTERM", abort);
    }
    return;
  }
  const taskless = NO_TASK_COMMANDS.includes(command);
  if (
    !(taskless || TASK_COMMANDS.includes(command)) ||
    (!taskless && !taskId) ||
    rest.length
  ) {
    throw new Error(
      "Use runtime start, complete, run, receipt, or x402-hire with TASK_ID; key-import, me, events and report-usage take no Task ID",
    );
  }
  if (taskless && taskId !== undefined)
    throw new Error(`runtime ${command} takes no Task ID`);
  const commandOptions =
    command === "run"
      ? RUN_OPTIONS
      : command === "complete"
        ? COMPLETE_OPTIONS
        : command === "report-usage"
          ? USAGE_OPTIONS
          : command === "events"
            ? EVENTS_OPTIONS
            : command === "x402-hire"
              ? X402_OPTIONS
              : NO_OPTIONS;
  if (
    command === "receipt" &&
    (options["organization-slug"] !== undefined ||
      options["coworker-id"] === undefined)
  )
    throw new Error(
      "runtime receipt reads a receipt as a Coworker, with --coworker-id ID on Preprod. To read one as yourself, use sokosumi tasks receipt TASK_ID [--organization-slug WORKSPACE_SLUG].",
    );
  for (const name of Object.keys(options)) {
    if (
      (!COMMON_OPTIONS.has(name) && !commandOptions.has(name)) ||
      ((taskless || TASK_SCOPED_COMMANDS.includes(command)) &&
        name === "organization-id")
    ) {
      throw new Error(
        TASK_SCOPED_COMMANDS.includes(command) && name === "organization-id"
          ? `runtime ${command} does not accept --organization-id; the Task ID selects the Task`
          : `runtime ${command} does not accept --${name}; runtime runs as a Coworker on Preprod`,
      );
    }
  }
  if (command === "key-import" && options["api-key-stdin"] !== true) {
    throw new Error(
      "runtime key-import requires --api-key-stdin with a coworker_* key",
    );
  }
  const coworkerId = requiredOption(options, "coworker-id");
  const personal = options.personal === true;
  if (
    personal &&
    (!["start", "complete", "run"].includes(command) ||
      options["organization-id"] !== undefined)
  )
    throw new Error(
      "--personal supports runtime start/complete/run and cannot be combined with --organization-id",
    );
  const organizationId = personal
    ? null
    : taskless || TASK_SCOPED_COMMANDS.includes(command)
      ? ""
      : requiredOption(options, "organization-id");
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  let apiKey: string | undefined;
  try {
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(900_000),
    ]);
    const hermes =
      command === "run"
        ? {
            provider: optionString(options, "provider"),
            model: optionString(options, "model"),
            hermesHome: requiredOption(options, "hermes-home"),
            runtimeDirectory: requiredOption(options, "runtime-directory"),
            hermesPath: optionString(options, "hermes-path"),
            timeoutMs: parsePositiveInteger(
              options["timeout-ms"],
              "--timeout-ms",
            ),
            signal,
          }
        : undefined;
    const resultText =
      command === "complete"
        ? readRuntimeFile(
            requiredOption(options, "result-file"),
            1_048_576,
            "Result file must contain UTF-8 text of at most 1 MiB",
          )
        : undefined;
    if (resultText !== undefined && !resultText.trim())
      throw new Error("Result file must not be empty");
    if (
      command === "report-usage" &&
      options["input-json"] === undefined &&
      options["input-file"] === undefined
    )
      throw new Error(
        "runtime report-usage needs --input-json or --input-file with the usage body",
      );
    const x402Request =
      command === "x402-hire"
        ? await readX402JobRequest(options, "runtime x402-hire")
        : undefined;
    const x402AgentId = optionString(options, "agent-id")?.trim();
    if (x402Request && !x402AgentId)
      throw new Error("runtime x402-hire requires --agent-id AGENT_ID");
    const usage =
      command === "report-usage"
        ? await readJsonObject(
            options["input-json"],
            options["input-file"],
            "--input",
          )
        : undefined;
    if (hermes)
      await (dependencies.preflight || preflightHermesRuntime)(hermes);
    if (options["api-key-stdin"] === true) {
      if (!readStdin && process.stdin.isTTY) {
        throw new Error(
          "Pipe a Coworker key into stdin; do not put secrets in command arguments",
        );
      }
      apiKey = parseRuntimeKeyInput(
        await (readStdin
          ? readStdin()
          : readRuntimeStdin(
              AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            )),
        coworkerId,
      );
    } else {
      apiKey = readRuntimeCredential(coworkerId, dependencies.credentialStore);
    }
    const client = createCoworkerHttpClient({
      apiKey,
      fetchImpl: dependencies.fetchImpl,
    });
    const knownSecrets = [apiKey];
    const rejectCredentialInResult = (text: string): string => {
      if (apiKey && text.includes(apiKey)) {
        throw new Error(
          "Task result contains the runtime credential. No result was submitted.",
        );
      }
      return text;
    };
    if (resultText !== undefined) rejectCredentialInResult(resultText);
    if (SELF_COMMANDS.includes(command)) {
      // Core answers these only for the Coworker's own key; print its JSON body as is.
      const page = new URLSearchParams();
      const limit = optionString(options, "limit");
      const cursor = optionString(options, "cursor");
      if (limit)
        page.set("limit", String(parsePositiveInteger(limit, "--limit")));
      if (cursor) page.set("cursor", cursor);
      if (command === "events") page.set("includeTotal", "false");
      const response =
        usage !== undefined
          ? await client.post("/v1/coworkers/me/usage", usage, signal)
          : await client.get(
              command === "me"
                ? "/v1/coworkers/me"
                : `/v1/coworkers/me/events?${page}`,
              signal,
            );
      writeJson(stdout, redactSensitive(response, [apiKey]));
      return;
    }
    if (x402Request && x402AgentId) {
      await runX402Hire(
        x402Request,
        async (body) =>
          redactSensitive(
            await createTaskX402Job(client, taskId, x402AgentId, body, signal),
            knownSecrets,
          ) as X402JobHire,
        stdout,
        options.json === true,
      );
      return;
    }
    if (command === "receipt") {
      const response = asRecord(
        await client.get(
          `/v1/tasks/${encodeURIComponent(taskId)}/receipt`,
          signal,
        ),
      );
      const receipt = asRecord(response.data);
      const safe = redactSensitive(receipt, [apiKey]);
      if (options.json) {
        writeJson(stdout, safe);
      } else {
        const message =
          receipt.settled === true
            ? `Seller receipt confirmed. onChainState=${String(receipt.onChainState ?? "unknown")}. txHash=${String(receipt.txHash ?? "unknown")}\n`
            : `Seller receipt not settled. onChainState=${String(receipt.onChainState ?? "unknown")}.\n`;
        stdout.write(redactErrorMessage(message, [apiKey]));
      }
      return;
    }
    if (command === "key-import") {
      const response = asRecord(await client.get("/v1/coworkers/me", signal));
      const coworker = asRecord(response.data);
      if (
        coworker.id !== coworkerId ||
        coworker.archivedAt !== null ||
        !Array.isArray(coworker.capabilities) ||
        !coworker.capabilities.includes("tasks")
      ) {
        throw new Error(
          "Runtime key must identify the requested active Coworker with Task capability",
        );
      }
      saveRuntimeCredential(coworkerId, apiKey, dependencies.credentialStore);
      if (options.json)
        writeJson(
          stdout,
          redactSensitive({ coworkerId, stored: true }, [apiKey]),
        );
      else
        stdout.write(
          redactErrorMessage(
            `Stored the Preprod runtime key for Coworker ${coworkerId} in the OS vault.\n`,
            [apiKey],
          ),
        );
      return;
    }
    const authorizePersonalWorkspace = personal
      ? async (ownerId: string, workspaceId: string) => {
          const scopedClient = createCoworkerHttpClient({
            apiKey: apiKey!,
            fetchImpl: dependencies.fetchImpl,
            contextUserId: ownerId,
          });
          await verifyPersonalWorkspace(scopedClient, workspaceId, signal);
        }
      : undefined;
    const context = {
      client,
      coworkerId,
      organizationId,
      taskId,
      signal,
      authorizePersonalWorkspace,
    };
    if (command === "start") {
      const task = await startRuntimeTask(context);
      if (options.json) writeJson(stdout, redactSensitive(task, [apiKey]));
      else
        stdout.write(
          redactErrorMessage(
            `Task ${task.id} is RUNNING.\n${task.name}\n${task.description ?? ""}\n`,
            [apiKey],
          ),
        );
      return;
    }
    const result =
      hermes !== undefined
        ? await executeRuntimeTask({
            ...context,
            execute: async (task) =>
              rejectCredentialInResult(
                await (dependencies.execute || executeHermesTask)({
                  ...hermes,
                  task: {
                    ...task,
                    name: redactErrorMessage(task.name, knownSecrets),
                    description:
                      task.description === null
                        ? null
                        : redactErrorMessage(task.description, knownSecrets),
                  },
                }),
              ),
          })
        : await completeRuntimeTask({ ...context, result: resultText ?? "" });
    const safeResult = redactSensitive(result, [apiKey]);
    if (options.json) writeJson(stdout, safeResult);
    else {
      const message = `Task ${result.taskId} completed. Event: ${result.eventId}\n`;
      stdout.write(redactErrorMessage(message, [apiKey]));
    }
  } catch (error) {
    throw new Error(redactErrorMessage(error, apiKey ? [apiKey] : []));
  } finally {
    process.removeListener("SIGINT", abort);
    process.removeListener("SIGTERM", abort);
  }
}
