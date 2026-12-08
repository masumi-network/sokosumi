import { randomUUID } from "node:crypto";
import type {
  X402JobHire,
  X402JobRequest,
} from "../../api/services/x402-job-service.js";
import {
  type CommandOptions,
  type CommandOutput,
  option,
  optionString,
  readOptionalJsonObject,
  validateChoice,
  writeJson,
  writeText,
} from "./command-helpers.js";

const X402_METHODS = ["GET", "POST"] as const;

/** Options `agents x402-hire` and `runtime x402-hire` read. */
export const X402_HIRE_OPTIONS = [
  "resource",
  "method",
  "input-json",
  "input-file",
  "max-credits",
  "idempotency-key",
  "name",
] as const;

/** A positive credit amount. Credits can be fractional (a hire can cost 0.7). */
export function parseMaxCredits(value: unknown): number {
  const text = typeof value === "string" ? value.trim() : "";
  const parsed = /^\+?(\d+\.?\d*|\.\d+)$/.test(text) ? Number(text) : NaN;
  if (!Number.isFinite(parsed) || parsed <= 0)
    throw new Error(
      "--max-credits is required: the most credits this hire may spend (a positive number)",
    );
  return parsed;
}

/** Reads the x402 hire flags. Generates an idempotency key when none is given. */
export async function readX402JobRequest(
  options: CommandOptions | undefined,
  command: string,
): Promise<X402JobRequest> {
  const resource = optionString(options, "resource")?.trim();
  if (!resource) throw new Error(`--resource URL is required for ${command}`);
  const maxCredits = parseMaxCredits(optionString(options, "max-credits"));
  const method = validateChoice(
    option(options, "method"),
    X402_METHODS,
    "--method",
  ) as X402JobRequest["method"];
  const body = await readOptionalJsonObject(
    option(options, "input-json"),
    option(options, "input-file"),
    "input",
  );
  return {
    resource,
    ...(method ? { method } : {}),
    ...(body ? { body } : {}),
    maxCredits,
    idempotencyKey: optionString(options, "idempotency-key") || randomUUID(),
    ...(optionString(options, "name")?.trim()
      ? { name: optionString(options, "name")?.trim() }
      : {}),
  };
}

/**
 * Runs one hire. On failure the error names the idempotency key: a retry with
 * the same key returns the first Job and never charges twice.
 */
export async function runX402Hire(
  request: X402JobRequest,
  hire: (request: X402JobRequest) => Promise<X402JobHire>,
  stdout: CommandOutput,
  json: boolean,
  stderr: CommandOutput = process.stderr,
): Promise<void> {
  // Print the key before the call: an interrupted hire may already be charged.
  stderr.write(`idempotency key: ${request.idempotencyKey}\n`);
  let result: X402JobHire;
  try {
    result = await hire(request);
  } catch (error) {
    // A key that hired another agent cannot be retried; every other failure can.
    const kind = (error as { body?: { kind?: unknown } }).body?.kind;
    if (error instanceof Error && kind !== "x402_job_key_reused")
      error.message += `\nRetry with --idempotency-key ${request.idempotencyKey} so a charged hire is not charged twice.`;
    throw error;
  }
  if (json) {
    writeJson(stdout, { ...result, idempotencyKey: request.idempotencyKey });
    return;
  }
  const { job } = result;
  writeText(stdout, [
    `x402 job ${job.id || "unknown"}`,
    `status: ${job.status || "unknown"}`,
    job.agentId ? `agent: ${job.agentId}` : undefined,
    `charged credits: ${result.chargedCredits ?? "-"} (quoted ${result.quotedCredits ?? "-"})`,
    `idempotency key: ${request.idempotencyKey}`,
    result.result ? `result: ${result.result}` : undefined,
  ]);
}
