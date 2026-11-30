#!/usr/bin/env node

import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  afterCommand,
  defaultUpdateContext,
} from "../src/cli/commands/update.js";
import { classifyError } from "../src/cli/errors.js";
import {
  type CliDependencies,
  type CliResult,
  parseArgv,
  runCli,
} from "../src/cli/index.js";
import { redactErrorMessage } from "../src/error-redaction.js";

export async function main(
  argv: string[] = process.argv.slice(2),
  dependencies: CliDependencies = {},
): Promise<CliResult> {
  return runCli(argv, dependencies);
}

export function isDirectEntrypoint(
  argvPath: string | undefined = process.argv[1],
  moduleUrl: string = import.meta.url,
): boolean {
  if (!argvPath) return false;
  try {
    return realpathSync(argvPath) === fileURLToPath(moduleUrl);
  } catch {
    return false;
  }
}

/** The update notice and background check, after a command that succeeded. */
export async function afterSuccessfulCommand(
  argv: string[] = process.argv.slice(2),
): Promise<void> {
  const { positionals, options } = parseArgv(argv);
  if (options.help || options.version) return;
  if (positionals[0] === "update" || positionals[0] === "version") return;
  await afterCommand(defaultUpdateContext(), {
    json: options.json === true,
    runtime: positionals[0] === "runtime",
    isTTY: process.stderr.isTTY === true,
    stderr: process.stderr,
  });
}

if (isDirectEntrypoint()) {
  main()
    .then(() => afterSuccessfulCommand().catch(() => {}))
    .catch((error: unknown) => {
      const { exitCode } = classifyError(error);
      if (process.argv.slice(2).includes("--json")) {
        // runCli already wrote the structured JSON error to stdout.
        process.exitCode = exitCode;
        return;
      }
      process.stderr.write(`${redactErrorMessage(error)}\n`);
      process.exitCode = exitCode;
    });
}
