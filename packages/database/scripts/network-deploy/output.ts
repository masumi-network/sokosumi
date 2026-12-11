import { stripVTControlCharacters } from "node:util";
import type { Role } from "./artifact.js";

export interface ChildExit {
  code: number;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

export function childOutcome(
  run: ChildExit,
  role: Role,
  cancelled: boolean,
  step: "deploy" | "resolve" = "deploy",
) {
  const firstError = stripVTControlCharacters(run.stderr)
    .split(/\r?\n/)
    .find((line) => line.startsWith("Error:"));
  const prismaCode = firstError?.match(
    /^Error: (P1001|P1011|P3005|P3009|P3018|P3008|P3011|P3012|P3017)(?=[:\s]|$)/,
  )?.[1];
  const retryable =
    !cancelled &&
    run.code !== 0 &&
    run.signal === null &&
    firstError?.startsWith("Error: P1001:") === true;
  const code = cancelled ? 1 : run.code;
  const output = [
    `step=${step} role=${role} exit=${code}`,
    run.signal && `signal=${run.signal}`,
    cancelled ? "cancelled" : prismaCode,
  ]
    .filter(Boolean)
    .join(" ");
  return { code, signal: run.signal, output, retryable };
}
